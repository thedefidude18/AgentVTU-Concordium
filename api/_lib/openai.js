import { HttpError } from "../_shared.js";

const OPENAI_MODELS_URL = "https://api.openai.com/v1/models";
const OPENAI_CHAT_URL = "https://api.openai.com/v1/chat/completions";
const MODEL_CACHE_TTL_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 45 * 1000;
const DEFAULT_MODEL_PREFERENCE = [
  "gpt-4o-mini",
  "gpt-4.1-mini",
  "gpt-4o",
  "gpt-4.1",
  "gpt-4.1-nano",
  "gpt-5-mini",
  "gpt-5",
];
const UNSUPPORTED_MODEL_MARKERS = [
  "audio",
  "transcribe",
  "tts",
  "realtime",
  "embedding",
  "moderation",
  "image",
  "codex",
  "search",
  "deep-research",
];

let modelCache = null;

function requireApiKey() {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new HttpError(503, "OPENAI_NOT_CONFIGURED", "OpenAI is not configured on the server.");
  }
  return apiKey;
}

function configuredModelIds() {
  return String(process.env.OPENAI_CHAT_MODELS || "")
    .split(",")
    .map((id) => id.trim())
    .filter(Boolean);
}

function isSupportedChatModelId(id) {
  if (typeof id !== "string" || !/^(gpt-(4o|4\.1|5)|o4)(-|$)/i.test(id)) return false;
  const normalized = id.toLowerCase();
  return !UNSUPPORTED_MODEL_MARKERS.some((marker) => normalized.includes(marker));
}

function modelDisplayName(id) {
  const datedVersion = id.match(/^(.*)-(\d{4}-\d{2}-\d{2})$/);
  const baseId = datedVersion?.[1] || id;
  const knownNames = {
    "gpt-4o-mini": "GPT-4o mini",
    "gpt-4o": "GPT-4o",
    "gpt-4.1-mini": "GPT-4.1 mini",
    "gpt-4.1-nano": "GPT-4.1 nano",
    "gpt-4.1": "GPT-4.1",
    "gpt-5-mini": "GPT-5 mini",
    "gpt-5": "GPT-5",
  };
  const name = knownNames[baseId] || baseId
    .replace(/^gpt-/i, "GPT-")
    .replace(/^o4/i, "O4")
    .replace(/-/g, " ");
  return datedVersion ? name + " (" + datedVersion[2] + ")" : name;
}

function modelPreferenceIndex(modelId) {
  const index = DEFAULT_MODEL_PREFERENCE.findIndex((preferred) =>
    modelId === preferred || modelId.startsWith(preferred + "-"),
  );
  return index < 0 ? DEFAULT_MODEL_PREFERENCE.length : index;
}

export function normalizeOpenAIModels(payload, allowedModelIds = configuredModelIds()) {
  if (!Array.isArray(payload?.data)) {
    throw new HttpError(502, "OPENAI_MODELS_INVALID", "OpenAI returned an invalid model list.");
  }
  const allow = new Set(allowedModelIds);
  const hasAllowList = allow.size > 0;
  const availableIds = new Set(payload.data.flatMap((model) =>
    typeof model?.id === "string" ? [model.id] : [],
  ));
  const seen = new Set();
  return payload.data.flatMap((model) => {
    const datedBase = typeof model?.id === "string"
      ? model.id.match(/^(.*)-\d{4}-\d{2}-\d{2}$/)?.[1]
      : null;
    if (
      typeof model?.id !== "string" ||
      !isSupportedChatModelId(model.id) ||
      (hasAllowList && !allow.has(model.id)) ||
      (datedBase && availableIds.has(datedBase)) ||
      seen.has(model.id)
    ) return [];
    seen.add(model.id);
    return [{ id: model.id, name: modelDisplayName(model.id) }];
  }).sort((a, b) =>
    modelPreferenceIndex(a.id) - modelPreferenceIndex(b.id) || a.id.localeCompare(b.id),
  ).slice(0, 8);
}

export function chooseOpenAIModel(models, preferredId = process.env.OPENAI_CHAT_MODEL || "gpt-4o-mini") {
  if (!Array.isArray(models) || models.length === 0) {
    throw new HttpError(503, "OPENAI_NO_TOOL_MODELS", "No supported OpenAI chat models are available for this project.");
  }
  return models.find((model) => model.id === preferredId)?.id || models[0].id;
}

export function chooseRequestedOpenAIModel(models, requestedId) {
  if (typeof requestedId === "string" && requestedId) {
    const requested = Array.isArray(models) ? models.find((model) => model.id === requestedId) : null;
    if (requested) return requested.id;
  }
  return chooseOpenAIModel(models);
}

export function listOpenAIChatModels(models) {
  return Array.isArray(models)
    ? models.map(({ id, name }) => ({ id, name: name || modelDisplayName(id) }))
    : [];
}

async function fetchWithTimeout(url, options = {}, fetchImplementation = fetch) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetchImplementation(url, { ...options, signal: controller.signal });
  } catch (error) {
    if (error?.name === "AbortError") {
      throw new HttpError(504, "OPENAI_TIMEOUT", "OpenAI did not respond in time. Try again.");
    }
    throw new HttpError(503, "OPENAI_UNAVAILABLE", "OpenAI is temporarily unavailable.");
  } finally {
    clearTimeout(timeout);
  }
}

async function responseError(response, defaultCode, defaultMessage) {
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    // Keep the provider response body out of the user-facing error.
  }
  const code = payload?.error?.code || payload?.error?.type || "";
  if (response.status === 401 || response.status === 403) {
    throw new HttpError(503, "OPENAI_AUTH_FAILED", "OpenAI rejected the server API key or the key lacks model access.");
  }
  if (response.status === 429 && /quota|billing|credit/i.test(String(code))) {
    throw new HttpError(503, "OPENAI_QUOTA_EXCEEDED", "The OpenAI project has reached its API quota. Check its billing and usage limits.");
  }
  if (response.status === 429) {
    throw new HttpError(503, "OPENAI_RATE_LIMITED", "OpenAI is rate-limiting requests. Try again shortly.");
  }
  throw new HttpError(502, defaultCode, defaultMessage);
}

export async function getOpenAIModels({
  apiKey = requireApiKey(),
  fetchImplementation = fetch,
  now = Date.now,
  forceRefresh = false,
} = {}) {
  if (!forceRefresh && modelCache && modelCache.expiresAt > now()) return modelCache.models;
  const response = await fetchWithTimeout(
    OPENAI_MODELS_URL,
    {
      headers: {
        Authorization: "Bearer " + apiKey,
        Accept: "application/json",
      },
    },
    fetchImplementation,
  );
  if (!response.ok) {
    await responseError(response, "OPENAI_MODELS_UNAVAILABLE", "OpenAI could not provide the model list.");
  }
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new HttpError(502, "OPENAI_MODELS_INVALID", "OpenAI returned an invalid model list.");
  }
  const models = normalizeOpenAIModels(payload);
  if (models.length === 0) {
    throw new HttpError(503, "OPENAI_NO_TOOL_MODELS", "No supported OpenAI chat models are available for this project.");
  }
  modelCache = { models, expiresAt: now() + MODEL_CACHE_TTL_MS };
  return models;
}

export async function createOpenAICompletion({
  apiKey = requireApiKey(),
  model,
  messages,
  tools,
  fetchImplementation = fetch,
}) {
  const response = await fetchWithTimeout(
    OPENAI_CHAT_URL,
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + apiKey,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model,
        messages,
        tools,
        tool_choice: "auto",
        parallel_tool_calls: false,
        max_completion_tokens: 1200,
      }),
    },
    fetchImplementation,
  );
  if (!response.ok) {
    await responseError(response, "OPENAI_COMPLETION_FAILED", "OpenAI could not complete this chat request.");
  }
  try {
    const payload = await response.json();
    const choice = payload?.choices?.[0];
    if (!choice?.message || typeof choice.message !== "object") {
      throw new Error("Missing completion message.");
    }
    return choice.message;
  } catch {
    throw new HttpError(502, "OPENAI_RESPONSE_INVALID", "OpenAI returned an invalid chat response.");
  }
}
