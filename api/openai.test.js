import assert from "node:assert/strict";
import test from "node:test";
import {
  chooseOpenAIModel,
  chooseRequestedOpenAIModel,
  normalizeOpenAIModels,
} from "./_lib/openai.js";

test("keeps general OpenAI chat models and filters specialist endpoints", () => {
  const models = normalizeOpenAIModels({
    data: [
      { id: "gpt-4.1-mini" },
      { id: "gpt-4o-mini" },
      { id: "gpt-4o-mini-tts" },
      { id: "text-embedding-3-small" },
      { id: "gpt-5.3-codex" },
    ],
  });
  assert.deepEqual(models.map((model) => model.id), ["gpt-4o-mini", "gpt-4.1-mini"]);
  assert.equal(models[0].name, "GPT-4o mini");
});

test("chooses GPT-4o mini by default and honors a valid user selection", () => {
  const models = [
    { id: "gpt-4.1-mini", name: "GPT-4.1 mini" },
    { id: "gpt-4o-mini", name: "GPT-4o mini" },
  ];
  assert.equal(chooseOpenAIModel(models), "gpt-4o-mini");
  assert.equal(chooseRequestedOpenAIModel(models, "gpt-4.1-mini"), "gpt-4.1-mini");
  assert.equal(chooseRequestedOpenAIModel(models, "not-enabled"), "gpt-4o-mini");
});

test("reports when no supported OpenAI chat models are enabled", () => {
  assert.throws(
    () => chooseOpenAIModel([]),
    (error) => error.code === "OPENAI_NO_TOOL_MODELS",
  );
});
