// Anthropic client (official SDK, direct API) for the coach's structured output.
// Schemas are written in Gemini format (lib/ai/prompt.ts): here they become JSON
// Schema for `output_config.format`. If the API rejects the schema (400) it retries
// once without the format, with the schema in the prompt and a tolerant parse
// (like lib/ai/openrouter.ts). The real validation stays in the callers' zod parsers.
import "server-only";

import Anthropic from "@anthropic-ai/sdk";
import type { Schema } from "@google/genai";
import { extractJson, toAnthropicSchema, toJsonSchema } from "./json-schema.ts";
import { anthropicPrice, isGeneration5, supportsFallbacks } from "./anthropic-models.ts";
import { AnthropicRefusalError, AnthropicTimeoutError, isBillingError } from "./anthropic-errors.ts";
import { anthropicBlocks, type Prompt } from "./prompt-cache.ts";
import { InvalidAiResponseError } from "./retry.ts";
import { anthropicUsage, type AiUsage } from "./usage.ts";

export { AnthropicRefusalError, AnthropicTimeoutError } from "./anthropic-errors.ts";

const DEADLINE_MS = 180_000;
/**
 * Output cap (thinking included). The coach's JSON with a whole plan is far below
 * it, and a cap that is not reached costs nothing; the 5.x models allow 128K and
 * the skill's default for streaming is 64K. Older hand-typed ids get a safe 8K.
 */
const MAX_TOKENS_5X = 64_000;
const MAX_TOKENS_LEGACY = 8_192;

/**
 * Effort for the coach, on both chat and analyses: `medium`.
 * - The numbers (pace, load, zones) are computed by lib/metrics; the model only
 *   writes text and plan structure on top of them, so deeper reasoning buys little.
 * - It is the default of Opus 5.5 and Haiku 5.5; Sonnet 5.5 defaults to `high`, so
 *   it is set explicitly (costs and latency, one effort for the whole route).
 * - Thinking: omitted on purpose. Opus 5.5 / Sonnet 5.5 / Haiku 5.5 run adaptive
 *   thinking when `thinking` is absent; `disabled` would be a 400 on Opus 5.5 and
 *   Sonnet 5.5, and `budget_tokens` is removed. Effort is the only control.
 */
const EFFORT = "medium" as const;

const FALLBACK_BETA = "server-side-fallback-2026-07-01";

const FORMAT_HINT = "Rispondi esclusivamente con un oggetto JSON valido, senza testo prima o dopo.";

function client(apiKey: string): Anthropic {
  if (!apiKey.trim()) throw new Error("Chiave Anthropic personale non configurata");
  return new Anthropic({ apiKey });
}

/** Checks the key without spending: listing the models is free. */
export async function verifyAnthropicKey(apiKey: string): Promise<void> {
  await client(apiKey).models.list({ limit: 1 }, { signal: AbortSignal.timeout(15_000) });
}

/**
 * Structured output `T` from a Claude model, with tokens and cost from the price
 * list. Streams and waits for `.finalMessage()`: the slow models write for minutes
 * and the SDK refuses non-streaming requests with a large `max_tokens`.
 */
export async function generateAnthropic<T>(
  prompt: Prompt,
  schema: Schema,
  opts: { apiKey: string; model: string; /** Instant (ms) by which to finish; default 3 minutes from now. */ deadlineAt?: number },
): Promise<{ data: T; usage: AiUsage }> {
  const jsonSchema = toJsonSchema(schema);
  const gen5 = isGeneration5(opts.model);
  const deadline = opts.deadlineAt ?? Date.now() + DEADLINE_MS;
  const api = client(opts.apiKey);

  const run = async (withFormat: boolean) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new AnthropicTimeoutError();
    // The format instructions are the same text in both attempts except the schema,
    // which is only added when the API format is not used.
    const preamble = withFormat ? FORMAT_HINT : `${FORMAT_HINT} Conforme a questo JSON Schema:\n${JSON.stringify(jsonSchema)}`;
    const { system, messages } = anthropicBlocks(prompt, preamble);
    const fallbacks = supportsFallbacks(opts.model);
    const stream = api.beta.messages.stream(
      {
        model: opts.model,
        max_tokens: gen5 ? MAX_TOKENS_5X : MAX_TOKENS_LEGACY,
        system,
        messages,
        // Empty for an older hand-typed id on the retry without format: then the field is left out.
        ...(gen5 || withFormat
          ? {
              output_config: {
                ...(gen5 ? { effort: EFFORT } : {}),
                ...(withFormat ? { format: { type: "json_schema" as const, schema: toAnthropicSchema(jsonSchema) } } : {}),
              },
            }
          : {}),
        // Refusal fallbacks: "default" picks the substitute by refusal category
        // (Opus/Sonnet 5.5). Not on Haiku: no server-side fallback exists for it.
        ...(fallbacks ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
      },
      { signal: AbortSignal.timeout(remaining) },
    );
    try {
      return await stream.finalMessage();
    } catch (error) {
      // Our own deadline fired (the SDK reports it as a user abort).
      if (error instanceof Anthropic.APIUserAbortError && Date.now() >= deadline - 50) throw new AnthropicTimeoutError();
      throw error;
    }
  };

  let message: Awaited<ReturnType<typeof run>>;
  try {
    message = await run(true);
  } catch (error) {
    // The API rejected the schema or the format: once more, schema in the prompt.
    // A 400 for exhausted credit is not about the format.
    if (error instanceof Anthropic.BadRequestError && !isBillingError(error)) message = await run(false);
    else throw error;
  }

  // Billed model: the one that answered (a fallback may have). A fallback target
  // outside our list has no price here: the cost stays unknown instead of wrong.
  const served = message.model || opts.model;
  const promptTokens = (message.usage.input_tokens ?? 0) + (message.usage.cache_read_input_tokens ?? 0) + (message.usage.cache_creation_input_tokens ?? 0);
  const usage = anthropicUsage(served, message.usage, anthropicPrice(served, promptTokens));

  if (message.stop_reason === "refusal") {
    const refusal = new AnthropicRefusalError(message.stop_details?.category ?? null);
    refusal.usage = usage;
    throw refusal;
  }
  const text = message.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
  if (!text.trim()) throw new InvalidAiResponseError("Risposta vuota dal modello", usage);
  if (message.stop_reason === "max_tokens") {
    throw new InvalidAiResponseError("Risposta troncata: limite di token raggiunto", usage);
  }
  try {
    return { data: extractJson(text) as T, usage };
  } catch {
    throw new InvalidAiResponseError("Risposta del modello non in formato JSON", usage);
  }
}
