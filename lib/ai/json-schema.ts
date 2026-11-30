// Conversions for OpenAI-compatible providers (OpenRouter). Pure functions.

import type { Schema } from "@google/genai";

export type JsonSchema = Record<string, unknown>;

/** Gemini schema (Type.OBJECT, nullable…) → standard JSON Schema. */
export function toJsonSchema(schema: Schema): JsonSchema {
  const type = String(schema.type ?? "").toLowerCase();
  const out: JsonSchema = {};
  if (schema.description) out.description = schema.description;
  if (schema.enum) out.enum = schema.nullable ? [...schema.enum, null] : [...schema.enum];
  if (type === "object") {
    const properties = Object.fromEntries(
      Object.entries(schema.properties ?? {}).map(([key, value]) => [key, toJsonSchema(value)]),
    );
    out.properties = properties;
    out.required = schema.required ?? [];
    out.additionalProperties = false;
  }
  if (type === "array" && schema.items) out.items = toJsonSchema(schema.items);
  if (type) out.type = schema.nullable ? [type, "null"] : type;
  return out;
}

/** JSON from the response: accepts ```json blocks and text around the object. */
export function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : text).trim();
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start >= 0 && end > start) return JSON.parse(candidate.slice(start, end + 1));
    throw new Error("Risposta non in formato JSON");
  }
}


/**
 * Keywords the structured-output format rejects (claude-api skill, "JSON Schema
 * Limitations"): numeric constraints, string constraints, array size constraints.
 * `pattern`, `default` and `examples` go too: not in the documented supported set.
 */
const UNSUPPORTED_KEYWORDS = new Set([
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf",
  "minLength", "maxLength", "pattern", "minItems", "maxItems", "uniqueItems",
  "minProperties", "maxProperties", "default", "examples", "$schema",
]);

/** String formats the skill lists as supported; any other `format` is dropped. */
const SUPPORTED_FORMATS = new Set([
  "date-time", "time", "date", "duration", "email", "hostname", "uri", "ipv4", "ipv6", "uuid",
]);

const NULL_SCHEMA: JsonSchema = { type: "null" };

/** `type: ["string", "null"]` → `anyOf: [{type: "string"}, {type: "null"}]` (anyOf and null are documented). */
function nullableToAnyOf(schema: JsonSchema): JsonSchema {
  if (!Array.isArray(schema.type) || !schema.type.includes("null")) return schema;
  const types = schema.type.filter((t) => t !== "null");
  const { type: _type, description, enum: values, ...rest } = schema;
  void _type;
  const inner: JsonSchema = { ...rest, type: types.length === 1 ? types[0] : types };
  if (Array.isArray(values)) inner.enum = values.filter((v) => v !== null);
  return { ...(description ? { description } : {}), anyOf: [inner, NULL_SCHEMA] };
}

/**
 * JSON Schema adjusted for `output_config.format` (Anthropic): every object has
 * `additionalProperties: false` (the one thing the format requires), nullable types
 * use `anyOf`, and the unsupported keywords are dropped. `required` is kept as the
 * schema says (optional fields stay optional: the callers' zod parsers use nullish).
 * The real ranges are still validated by those parsers. Pure: does not modify the input.
 */
export function toAnthropicSchema(schema: JsonSchema): JsonSchema {
  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(schema)) {
    if (UNSUPPORTED_KEYWORDS.has(key)) continue;
    if (key === "format" && !SUPPORTED_FORMATS.has(String(value))) continue;
    if (key === "properties" && value && typeof value === "object") {
      out.properties = Object.fromEntries(
        Object.entries(value as Record<string, JsonSchema>).map(([name, sub]) => [name, toAnthropicSchema(sub)]),
      );
    } else if (key === "items" && value && typeof value === "object") {
      out.items = toAnthropicSchema(value as JsonSchema);
    } else if ((key === "anyOf" || key === "oneOf") && Array.isArray(value)) {
      out.anyOf = value.map((sub) => toAnthropicSchema(sub as JsonSchema));
    } else {
      out[key] = value;
    }
  }
  const isObject = out.type === "object" || (Array.isArray(out.type) && out.type.includes("object"));
  if (isObject) {
    out.required = Array.isArray(out.required) ? out.required : [];
    out.additionalProperties = false;
  }
  return nullableToAnyOf(out);
}
