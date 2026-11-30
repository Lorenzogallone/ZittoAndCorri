import assert from "node:assert/strict";
import test from "node:test";
import Anthropic from "@anthropic-ai/sdk";
import { Type, type Schema } from "@google/genai";
import { parseRouting, resolveTask, taskModel, withRoute, type ProviderAvailability } from "../lib/ai/routing.ts";
import { anthropicUsage, readUsage, sumUsage } from "../lib/ai/usage.ts";
import {
  ANTHROPIC_MODELS,
  DEFAULT_ANTHROPIC_MODEL,
  anthropicPrice,
  isAnthropicModelId,
  isGeneration5,
  normalizeAnthropicModel,
  supportsFallbacks,
} from "../lib/ai/anthropic-models.ts";
import { extractJson, toAnthropicSchema, toJsonSchema } from "../lib/ai/json-schema.ts";
import { anthropicBlocks } from "../lib/ai/prompt-cache.ts";
import { AnthropicRefusalError, AnthropicTimeoutError, anthropicErrorKey, isBillingError } from "../lib/ai/anthropic-errors.ts";

const all: ProviderAvailability = {
  gemini: { configured: true, model: "gemini-3.5-flash-lite" },
  openrouter: { configured: true, model: "openai/gpt-5-mini" },
  anthropic: { configured: true, model: null },
};
const none: ProviderAvailability = {
  gemini: { configured: false, model: null },
  openrouter: { configured: false, model: null },
  anthropic: { configured: false, model: null },
};

// ── routing ─────────────────────────────────────────────────────────────────

test("routing reads the Anthropic provider and model; the legacy provider can be anthropic", () => {
  const routing = parseRouting({ chat: { provider: "anthropic", anthropic: "claude-sonnet-5-5" } }, "gemini");
  assert.equal(routing.chat.provider, "anthropic");
  assert.equal(routing.chat.anthropic, "claude-sonnet-5-5");
  assert.equal(routing.analysis.provider, "gemini");
  assert.equal(parseRouting(null, "anthropic").analysis.provider, "anthropic");
  // Without a stored model the default applies: Opus 5.5.
  assert.equal(parseRouting(null, "anthropic").chat.anthropic, null);
  assert.deepEqual(resolveTask(parseRouting(null, "anthropic").chat, all), { provider: "anthropic", model: DEFAULT_ANTHROPIC_MODEL });
});

test("the model saved with the key is used when the task has none; an invalid id falls back to the default", () => {
  const route = { provider: "anthropic" as const, gemini: null, openrouter: null, anthropic: null };
  assert.equal(taskModel(route, "anthropic", { ...all, anthropic: { configured: true, model: "claude-haiku-5-5" } }), "claude-haiku-5-5");
  assert.equal(taskModel({ ...route, anthropic: "gpt-5" }, "anthropic", all), DEFAULT_ANTHROPIC_MODEL);
  assert.equal(taskModel(route, "anthropic", none), null);
});

test("the chosen provider is tried first, then the others in order gemini → openrouter → anthropic", () => {
  const route = (provider: "gemini" | "openrouter" | "anthropic") => ({ provider, gemini: null, openrouter: null, anthropic: null });
  assert.equal(resolveTask(route("anthropic"), all)?.provider, "anthropic");
  // Anthropic chosen but without a key: Gemini answers.
  assert.equal(resolveTask(route("anthropic"), { ...all, anthropic: { configured: false, model: null } })?.provider, "gemini");
  // OpenRouter chosen, only Anthropic configured.
  assert.deepEqual(resolveTask(route("openrouter"), { ...none, anthropic: { configured: true, model: null } }), {
    provider: "anthropic",
    model: DEFAULT_ANTHROPIC_MODEL,
  });
  // Gemini chosen, no Gemini key, OpenRouter before Anthropic.
  assert.equal(resolveTask(route("gemini"), { ...all, gemini: { configured: false, model: null } })?.provider, "openrouter");
  assert.equal(resolveTask(route("anthropic"), none), null);
});

test("switching provider keeps the Anthropic model chosen for the task", () => {
  let routing = parseRouting({ chat: { provider: "anthropic", anthropic: "claude-sonnet-5-5" } }, "gemini");
  routing = withRoute(routing, "chat", { provider: "gemini" });
  assert.equal(routing.chat.anthropic, "claude-sonnet-5-5");
});

// ── models ──────────────────────────────────────────────────────────────────

test("model list: exact ids and list prices from the skill; the default is Opus 5.5", () => {
  assert.deepEqual(ANTHROPIC_MODELS.map((m) => m.id), ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
  assert.equal(DEFAULT_ANTHROPIC_MODEL, "claude-opus-5-5");
  assert.deepEqual(anthropicPrice("claude-opus-5-5"), { input: 4, output: 20, cached: 0.2, cacheWrite: 5 });
  assert.deepEqual(anthropicPrice("claude-sonnet-5-5"), { input: 2, output: 10, cached: 0.1, cacheWrite: 2.5 });
  assert.equal(anthropicPrice("claude-haiku-5-5")?.input, 0.1);
  assert.equal(anthropicPrice("claude-sonnet-5-5")!.cacheWrite, 2 * 1.25);
  assert.equal(anthropicPrice("claude-future-9"), null);
  // Haiku 5.5: second rate card above 100K prompt tokens ($0.50 / $2.50, cache read 0.1x).
  assert.deepEqual(anthropicPrice("claude-haiku-5-5", 100_000), { input: 0.1, output: 0.5, cached: 0.01, cacheWrite: 0.125 });
  assert.deepEqual(anthropicPrice("claude-haiku-5-5", 100_001), { input: 0.5, output: 2.5, cached: 0.05, cacheWrite: 0.625 });
  assert.equal(anthropicPrice("claude-opus-5-5", 900_000)!.input, 4);
});

test("hand-typed ids: only ^claude-[a-z0-9-]+$", () => {
  for (const ok of ["claude-opus-5-5", "claude-sonnet-4-6", "claude-future-9"]) assert.ok(isAnthropicModelId(ok), ok);
  for (const bad of ["", "gpt-5", "Claude-opus", "claude_opus", "claude-", "claude opus", "claude-opus-5-5\n", "anthropic/claude-opus", "claude-" + "a".repeat(100)]) {
    assert.ok(!isAnthropicModelId(bad), JSON.stringify(bad));
  }
  assert.equal(normalizeAnthropicModel("nope"), DEFAULT_ANTHROPIC_MODEL);
  assert.equal(normalizeAnthropicModel("claude-sonnet-5-5"), "claude-sonnet-5-5");
});

test("effort and fallbacks only where the model supports them; never fallbacks on Haiku", () => {
  assert.ok(isGeneration5("claude-opus-5-5") && isGeneration5("claude-haiku-5-5") && isGeneration5("claude-sonnet-5"));
  assert.ok(!isGeneration5("claude-sonnet-4-6") && !isGeneration5("claude-3-5-haiku"));
  assert.ok(supportsFallbacks("claude-opus-5-5") && supportsFallbacks("claude-sonnet-5-5"));
  assert.ok(!supportsFallbacks("claude-haiku-5-5") && !supportsFallbacks("claude-opus-4-8"));
  assert.ok(!supportsFallbacks("claude-sonnet-5") && !supportsFallbacks("claude-fable-5"));
});

// ── cost ────────────────────────────────────────────────────────────────────

test("Anthropic input_tokens excludes cache: AiUsage.input_tokens is the sum and the cost counts each part", () => {
  const usage = anthropicUsage(
    "claude-opus-5-5",
    { input_tokens: 1_000, cache_read_input_tokens: 20_000, cache_creation_input_tokens: 5_000, output_tokens: 2_000 },
    anthropicPrice("claude-opus-5-5"),
  );
  assert.equal(usage.provider, "anthropic");
  assert.equal(usage.input_tokens, 26_000);
  assert.equal(usage.cached_tokens, 20_000);
  assert.equal(usage.cache_write_tokens, 5_000);
  assert.equal(usage.output_tokens, 2_000);
  // 1000×4 + 20000×0.2 + 5000×5 = 33 000 µ$ of prompt; 2000×20 = 40 000 µ$ of reply.
  assert.ok(Math.abs(usage.input_cost_usd! - 0.033) < 1e-9);
  assert.ok(Math.abs(usage.output_cost_usd! - 0.04) < 1e-9);
  assert.ok(Math.abs(usage.cost_usd! - 0.073) < 1e-9);
  assert.equal(usage.estimated, true);
});

test("Anthropic usage: no cache fields, unknown price and missing usage", () => {
  const plain = anthropicUsage("claude-haiku-5-5", { input_tokens: 10_000, output_tokens: 1_000, cache_read_input_tokens: null, cache_creation_input_tokens: null }, anthropicPrice("claude-haiku-5-5"));
  assert.equal(plain.input_tokens, 10_000);
  assert.equal(plain.cached_tokens, undefined);
  assert.equal(plain.cache_write_tokens, undefined);
  assert.ok(Math.abs(plain.cost_usd! - (10_000 * 0.1 + 1_000 * 0.5) / 1_000_000) < 1e-12);
  assert.equal(anthropicUsage("claude-future-9", { input_tokens: 5, output_tokens: 5 }, null).cost_usd, null);
  assert.equal(anthropicUsage("claude-opus-5-5", null, anthropicPrice("claude-opus-5-5")).cost_usd, null);
});

test("Anthropic usage can be summed and read back from the metadata", () => {
  const a = anthropicUsage("claude-opus-5-5", { input_tokens: 100, cache_creation_input_tokens: 900, output_tokens: 50 }, anthropicPrice("claude-opus-5-5"));
  const b = anthropicUsage("claude-opus-5-5", { input_tokens: 100, cache_read_input_tokens: 900, output_tokens: 50 }, anthropicPrice("claude-opus-5-5"));
  const total = sumUsage([a, b])!;
  assert.equal(total.input_tokens, 2_000);
  assert.equal(total.cache_write_tokens, 900);
  assert.equal(total.cached_tokens, 900);
  const back = readUsage(JSON.parse(JSON.stringify(total)));
  assert.equal(back?.provider, "anthropic");
  assert.equal(back?.cost_usd, total.cost_usd);
});

// ── JSON Schema for output_config.format ───────────────────────────────────

const coachLike: Schema = {
  type: Type.OBJECT,
  properties: {
    message: { type: Type.STRING, description: "reply" },
    score: { type: Type.INTEGER, minimum: 1, maximum: 10, nullable: true },
    kind: { type: Type.STRING, enum: ["easy", "long"], nullable: true },
    workouts: {
      type: Type.ARRAY,
      minItems: "1",
      items: {
        type: Type.OBJECT,
        properties: { date: { type: Type.STRING, pattern: "^\\d{4}" }, km: { type: Type.NUMBER, nullable: true }, note: { type: Type.STRING } },
        required: ["date", "km"],
      },
    },
  },
  required: ["message", "score", "kind", "workouts"],
} as unknown as Schema;

function walk(node: unknown, visit: (n: Record<string, unknown>) => void) {
  if (Array.isArray(node)) return node.forEach((n) => walk(n, visit));
  if (!node || typeof node !== "object") return;
  visit(node as Record<string, unknown>);
  Object.values(node).forEach((n) => walk(n, visit));
}

test("Anthropic schema: additionalProperties false on every object, unsupported keywords and formats gone, required untouched", () => {
  const base = toJsonSchema(coachLike);
  const snapshot = JSON.stringify(base);
  const out = toAnthropicSchema(base);
  assert.equal(JSON.stringify(base), snapshot, "does not mutate the input");
  const banned = ["minimum", "maximum", "minItems", "maxItems", "pattern", "minLength", "maxLength", "default", "multipleOf"];
  let objects = 0;
  walk(out, (node) => {
    for (const key of banned) assert.ok(!(key in node), `${key} left in schema`);
    if (node.type === "object") {
      objects++;
      assert.equal(node.additionalProperties, false);
      assert.ok(Array.isArray(node.required));
    }
    assert.ok(!Array.isArray(node.type) || !node.type.includes("null"), "nullable uses anyOf, not a type array");
  });
  assert.equal(objects, 2);
  // Optional stays optional: the zod parsers accept the field missing.
  const item = (out.properties as Record<string, { items: { required: string[] } }>).workouts.items;
  assert.deepEqual(item.required, ["date", "km"]);
  assert.deepEqual((out as { required: string[] }).required, ["message", "score", "kind", "workouts"]);
});

test("Anthropic schema: nullable fields become anyOf with null; enums lose the null inside the branch; unknown formats dropped", () => {
  const out = toAnthropicSchema(toJsonSchema(coachLike)) as { properties: Record<string, Record<string, unknown>> };
  assert.deepEqual(out.properties.score, { anyOf: [{ type: "integer" }, { type: "null" }] });
  assert.deepEqual(out.properties.kind, { anyOf: [{ type: "string", enum: ["easy", "long"] }, { type: "null" }] });
  assert.equal(out.properties.message.type, "string");
  assert.equal(out.properties.message.description, "reply");
  const odd = toAnthropicSchema({ type: "object", properties: { n: { type: "integer", format: "int32" }, d: { type: "string", format: "date" } } });
  assert.deepEqual(odd.properties, { n: { type: "integer" }, d: { type: "string", format: "date" } });
});

test("a tolerant parse still reads JSON wrapped in a code block (retry without format)", () => {
  assert.deepEqual(extractJson('```json\n{"a": 1}\n```'), { a: 1 });
  assert.deepEqual(extractJson('Ecco: {"a": 1} fine'), { a: 1 });
});

// ── prompt cache blocks ─────────────────────────────────────────────────────

test("Anthropic blocks: cache_control on the system and on the stable context, never on the variable tail", () => {
  const { system, messages } = anthropicBlocks({ system: "SYS", stable: "STABLE", variable: "VAR" }, "PRE");
  assert.equal(system.length, 1);
  assert.equal(system[0].text, "PRE\n\nSYS");
  assert.deepEqual(system[0].cache_control, { type: "ephemeral" });
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0].content.map((b) => [b.text, !!b.cache_control]), [["STABLE", true], ["VAR", false]]);
  // Same inputs → byte-identical prefix: the cache can hit.
  assert.equal(JSON.stringify(anthropicBlocks({ system: "SYS", stable: "STABLE", variable: "OTHER" }, "PRE").system), JSON.stringify(system));
});

test("Anthropic blocks: a plain string prompt has no cache points; empty parts never produce empty text blocks", () => {
  const plain = anthropicBlocks("ciao", "PRE");
  assert.deepEqual(plain.system, [{ type: "text", text: "PRE" }]);
  assert.deepEqual(plain.messages[0].content, [{ type: "text", text: "ciao" }]);
  const empty = anthropicBlocks({ system: "S", stable: "", variable: "" }, "PRE");
  assert.deepEqual(empty.messages[0].content, [{ type: "text", text: "." }]);
});

// ── typed errors → user key ─────────────────────────────────────────────────

const apiError = (status: number, type: string) =>
  Anthropic.APIError.generate(status, { type: "error", error: { type, message: "x" } }, "x", new Headers());

test("errors are classified by SDK class and body type, not by message text", () => {
  assert.equal(anthropicErrorKey(apiError(401, "authentication_error")), "anthropicInvalidKey");
  assert.equal(anthropicErrorKey(apiError(403, "permission_error")), "anthropicInvalidKey");
  assert.equal(anthropicErrorKey(apiError(402, "billing_error")), "anthropicNoCredit");
  assert.equal(anthropicErrorKey(apiError(400, "billing_error")), "anthropicNoCredit");
  assert.equal(anthropicErrorKey(apiError(404, "not_found_error")), "anthropicModelUnavailable");
  assert.equal(anthropicErrorKey(apiError(429, "rate_limit_error")), "anthropicRateLimit");
  assert.equal(anthropicErrorKey(apiError(529, "overloaded_error")), "anthropicOverloaded");
  assert.equal(anthropicErrorKey(apiError(400, "invalid_request_error")), "anthropicBadFormat");
  assert.equal(anthropicErrorKey(apiError(504, "timeout_error")), "anthropicTimeout");
  assert.equal(anthropicErrorKey(apiError(500, "api_error")), "anthropicFailed");
  assert.equal(anthropicErrorKey(new AnthropicRefusalError("cyber")), "anthropicRefusal");
  assert.equal(anthropicErrorKey(new AnthropicTimeoutError()), "anthropicTimeout");
  assert.equal(anthropicErrorKey(new Anthropic.APIConnectionTimeoutError()), "anthropicTimeout");
  // Not Anthropic's: left to the other providers.
  assert.equal(anthropicErrorKey(new Error("credit balance is too low")), null);
  assert.ok(isBillingError(apiError(400, "billing_error")) && !isBillingError(apiError(400, "invalid_request_error")));
});
