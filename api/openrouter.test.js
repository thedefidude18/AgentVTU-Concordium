import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseOpenRouterModel,
  normalizeOpenRouterModels,
} from "./_lib/openrouter.js";

const catalog = normalizeOpenRouterModels({
  data: [
    {
      id: "provider/free-tool",
      name: "Free Tool Model",
      context_length: 64000,
      supported_parameters: ["tools", "tool_choice"],
      pricing: { prompt: "0", completion: "0" },
    },
    {
      id: "provider/paid-tool",
      name: "Paid Tool Model",
      context_length: 128000,
      supported_parameters: ["tools"],
      pricing: { prompt: "0.000001", completion: "0.000002" },
    },
    {
      id: "provider/no-tools",
      name: "No Tools",
      supported_parameters: ["temperature"],
      pricing: { prompt: "0", completion: "0" },
    },
  ],
});

test("filters to tool-capable models and identifies free pricing from metadata", () => {
  assert.deepEqual(catalog.map((model) => model.id), ["provider/free-tool", "provider/paid-tool"]);
  assert.equal(catalog[0].free, true);
  assert.equal(catalog[1].free, false);
});

test("automatically picks a free tool-capable model and never falls back to paid models", () => {
  const models = [
    ...catalog,
    {
      id: "provider/best-free-tool",
      name: "Best Free Tool Model",
      contextLength: 128000,
      promptPrice: 0,
      completionPrice: 0,
      free: true,
    },
  ];
  assert.equal(chooseOpenRouterModel(models), "provider/best-free-tool");
  assert.throws(
    () => chooseOpenRouterModel([catalog[1]]),
    (error) => error.code === "OPENROUTER_NO_FREE_TOOL_MODELS",
  );
  assert.throws(
    () => chooseOpenRouterModel([]),
    (error) => error.code === "OPENROUTER_NO_TOOL_MODELS",
  );
});
