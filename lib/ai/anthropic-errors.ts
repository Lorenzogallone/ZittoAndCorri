// Typed Anthropic SDK errors → user message key (namespace "status", ai.<key>).
// Classifies by class and by the `type` field of the API error body, never by
// message text. No "server-only": tests build the errors and call it directly.
import Anthropic from "@anthropic-ai/sdk";

/** The model declined the request (stop_reason "refusal"); the call is still billed. */
export class AnthropicRefusalError extends Error {
  /** Tokens and cost of the refused response (you pay anyway). */
  usage?: unknown;
  readonly category: string | null;
  constructor(category: string | null) {
    super(`Richiesta rifiutata dal modello${category ? ` (${category})` : ""}`);
    this.name = "AnthropicRefusalError";
    this.category = category;
  }
}

/** The deadline expired before the model finished. */
export class AnthropicTimeoutError extends Error {
  constructor() {
    super("Il modello non ha finito in tempo");
    this.name = "AnthropicTimeoutError";
  }
}

/** Body `error.type` of an API error, e.g. "billing_error" or "overloaded_error". */
export function apiErrorType(error: unknown): string | null {
  const body = (error as { error?: { error?: { type?: unknown }; type?: unknown } } | null)?.error;
  const type = body?.error?.type ?? body?.type;
  return typeof type === "string" ? type : null;
}

/** Exhausted credit: HTTP 402, or a 400 whose body type is billing_error. */
export function isBillingError(error: unknown): boolean {
  return error instanceof Anthropic.PaymentRequiredError || apiErrorType(error) === "billing_error";
}

export function isAnthropicError(error: unknown): boolean {
  return error instanceof Anthropic.APIError || error instanceof AnthropicRefusalError || error instanceof AnthropicTimeoutError;
}

/** Key under ai.* in messages/<lang>/status.json; null if the error is not from Anthropic. */
export function anthropicErrorKey(error: unknown): string | null {
  if (error instanceof AnthropicRefusalError) return "anthropicRefusal";
  if (error instanceof AnthropicTimeoutError || error instanceof Anthropic.APIConnectionTimeoutError) return "anthropicTimeout";
  if (!(error instanceof Anthropic.APIError)) return null;
  if (isBillingError(error)) return "anthropicNoCredit";
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return "anthropicInvalidKey";
  if (error instanceof Anthropic.NotFoundError) return "anthropicModelUnavailable";
  if (error instanceof Anthropic.RateLimitError) return "anthropicRateLimit";
  if (error instanceof Anthropic.OverloadedError || apiErrorType(error) === "overloaded_error" || error.status === 529) return "anthropicOverloaded";
  if (error instanceof Anthropic.GatewayTimeoutError || error instanceof Anthropic.RequestTimeoutError) return "anthropicTimeout";
  if (error instanceof Anthropic.BadRequestError || error instanceof Anthropic.UnprocessableEntityError) return "anthropicBadFormat";
  return "anthropicFailed";
}
