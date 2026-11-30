// Curated Anthropic models for the coach (direct API). Pure module: used by
// the client, the cost calculation and the settings UI. Ids and prices come
// from the claude-api skill (cached 2026-11-03), never from memory.

export interface AnthropicModel {
  id: string;
  label: string;
  /** Dollars per million tokens. */
  input: number;
  output: number;
  /** Cache read; cache write is 1.25x the input (5-minute cache). */
  cacheRead: number;
  /** Server-side refusal fallbacks ("default") apply; not offered on Haiku. */
  fallbacks: boolean;
}

export const ANTHROPIC_MODELS: readonly AnthropicModel[] = [
  { id: "claude-opus-5-5", label: "Claude Opus 5.5", input: 4, output: 20, cacheRead: 0.2, fallbacks: true },
  { id: "claude-sonnet-5-5", label: "Claude Sonnet 5.5", input: 2, output: 10, cacheRead: 0.1, fallbacks: true },
  { id: "claude-haiku-5-5", label: "Claude Haiku 5.5", input: 0.1, output: 0.5, cacheRead: 0.01, fallbacks: false },
];

/** Default from the skill: the most capable model; the user lowers it per task in settings. */
export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";

/** Cache write price multiplier (5-minute TTL). */
export const CACHE_WRITE_MULTIPLIER = 1.25;

/** Hand-typed ids: Claude family names only, e.g. "claude-sonnet-5-5". */
const CUSTOM_ID = /^claude-[a-z0-9-]+$/;

export const isAnthropicModelId = (value: unknown): value is string =>
  typeof value === "string" && value.length <= 80 && CUSTOM_ID.test(value);

export const isCuratedAnthropicModel = (id: string) => ANTHROPIC_MODELS.some((m) => m.id === id);

export const anthropicModelLabel = (id: string | null | undefined) =>
  ANTHROPIC_MODELS.find((m) => m.id === id)?.label.replace(/^Claude /, "") ?? id ?? null;

/** Valid id or the default. */
export function normalizeAnthropicModel(value: string | null | undefined): string {
  return isAnthropicModelId(value) ? value : DEFAULT_ANTHROPIC_MODEL;
}

/** Price list of a curated model; null for a hand-typed id (cost unknown). */
export function anthropicPrice(id: string): { input: number; output: number; cached: number; cacheWrite: number } | null {
  const model = ANTHROPIC_MODELS.find((m) => m.id === id);
  return model ? { input: model.input, output: model.output, cached: model.cacheRead, cacheWrite: model.input * CACHE_WRITE_MULTIPLIER } : null;
}

/**
 * Generation 5 families (Opus/Sonnet/Haiku 5.x, Fable): accept `output_config.effort`
 * and adaptive thinking, and allow a 128K output. Older hand-typed ids get neither.
 */
export const isGeneration5 = (id: string) => /^claude-(opus|sonnet|haiku|fable|mythos)-5(-|$)/.test(id);

/** Server-side fallbacks on refusal: Opus/Sonnet/Fable 5.x, never Haiku. */
export const supportsFallbacks = (id: string) => /^claude-(opus|sonnet|fable)-5(-|$)/.test(id);
