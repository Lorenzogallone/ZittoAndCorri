"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";
import { refreshTimeInZones } from "@/lib/ingest/zone-refresh";
import { sanitizePrefs, type ThemePrefs } from "@/lib/theme";
import crypto from "crypto";
import { verifyGeminiApiKey } from "@/lib/ai/gemini";
import {
  removeAnthropicApiKey,
  removeGeminiApiKey,
  removeOpenRouterApiKey,
  setAiProvider,
  setAiRoute,
  storeAnthropicApiKey,
  storeGeminiApiKey,
  storeOpenRouterApiKey,
  type AiProvider,
  type AiTask,
} from "@/lib/ai/credentials";
import { OpenRouterError, verifyOpenRouterKey } from "@/lib/ai/openrouter";
import { isGeminiModelId } from "@/lib/ai/models";
import Anthropic from "@anthropic-ai/sdk";
import { verifyAnthropicKey } from "@/lib/ai/anthropic";
import { isAnthropicModelId } from "@/lib/ai/anthropic-models";

export interface ProfileFormState {
  error?: string;
  ok?: boolean;
}

function optInt(formData: FormData, key: string): number | null {
  const raw = formData.get(key);
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.round(n) : null;
}

export async function updateProfile(
  _prevState: ProfileFormState,
  formData: FormData,
): Promise<ProfileFormState> {
  const t = await getTranslations("settings.errors");
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const max_hr = optInt(formData, "max_hr");
  const resting_hr = optInt(formData, "resting_hr");
  const birthdateRaw = String(formData.get("birthdate") ?? "").trim();
  const birthdate = birthdateRaw || null;

  if (max_hr != null && resting_hr != null && max_hr <= resting_hr) {
    return { error: t("hrOrder") };
  }

  const { error } = await supabase
    .from("profiles")
    .upsert(
      { id: user.id, max_hr, resting_hr, birthdate },
      { onConflict: "id" },
    );

  if (error) return { error: error.message };

  // FC max o a riposo cambiate: le zone delle corse salvate vanno ricalcolate,
  // altrimenti il carico confronta settimane misurate con soglie diverse.
  try {
    await refreshTimeInZones(supabase, user.id);
  } catch (refreshError) {
    console.error("updateProfile zone refresh:", refreshError instanceof Error ? refreshError.message : refreshError);
  }

  revalidatePath("/settings");
  revalidatePath("/profile");
  revalidatePath("/activities");
  return { ok: true };
}

/**
 * Persiste le preferenze tema sul profilo (sincronizzazione cross-device).
 * I valori vengono sanificati lato server. Best-effort: l'applicazione live del
 * tema è già avvenuta sul client, qui garantiamo solo la durabilità. Tollerante
 * se la migration 0005 non è ancora stata applicata (logga e non blocca). */
export async function updateThemePrefs(
  input: { mode?: string; accent?: string; style?: string },
): Promise<{ error?: string; ok?: boolean }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const prefs: ThemePrefs = sanitizePrefs(input);

  const { error } = await supabase
    .from("profiles")
    .upsert(
      {
        id: user.id,
        theme_mode: prefs.mode,
        theme_accent: prefs.accent,
        theme_style: prefs.style,
      },
      { onConflict: "id" },
    );

  if (error) {
    console.error("updateThemePrefs:", error.message);
    return { error: error.message };
  }

  // NB: niente revalidatePath qui. Il tema è già applicato live sul client
  // (applyThemePrefs) e qui lo rendiamo solo durevole; rivalidare il ROOT layout
  // costringerebbe Next a un reload completo del documento — in PWA standalone
  // si vede come l'app che si ricarica (a volte restando bloccata sullo splash).
  // Il seed aggiornato dal DB viene comunque letto al prossimo caricamento.
  return { ok: true };
}

export async function regenerateApiKey(): Promise<{ error?: string; ok?: boolean; key?: string }> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const newKey = crypto.randomUUID();

  const { error } = await supabase
    .from("profiles")
    .update({ api_key: newKey })
    .eq("id", user.id);

  if (error) return { error: error.message };

  revalidatePath("/settings");
  return { ok: true, key: newKey };
}

export async function saveGeminiApiKey(
  apiKey: string,
): Promise<{ error?: string; ok?: boolean }> {
  const t = await getTranslations("settings.errors");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const key = apiKey.trim();
  if (key.length < 16) return { error: t("geminiKeyInvalidFormat") };

  try {
    await verifyGeminiApiKey(key);
    await storeGeminiApiKey(user.id, key);
  } catch (error) {
    console.error("saveGeminiApiKey:", error instanceof Error ? error.message : error);
    return { error: t("geminiKeyRejected") };
  }
  return { ok: true };
}

export async function deleteGeminiApiKey(): Promise<{ error?: string; ok?: boolean }> {
  const t = await getTranslations("settings.errors");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  try {
    await removeGeminiApiKey(user.id);
  } catch (error) {
    console.error("deleteGeminiApiKey:", error instanceof Error ? error.message : error);
    return { error: t("keyRemoveFailed") };
  }
  return { ok: true };
}

// ── OpenRouter e modelli per compito ────────────────────────────────────────

/** Id del catalogo OpenRouter, es. "openai/gpt-5-mini" o "meta-llama/llama-4:free". */
const isOpenRouterModel = (model: string) => /^[a-z0-9][\w.-]*\/[\w.:-]+$/i.test(model) && model.length <= 120;

const notMigrated = (error: unknown) => {
  const code = (error as { code?: string } | null)?.code;
  return code === "PGRST202" || code === "42P01" || code === "PGRST205" || code === "42703";
};

export async function saveOpenRouterKey(apiKey: string): Promise<{ error?: string; ok?: boolean }> {
  const t = await getTranslations("settings.errors");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const key = apiKey.trim();
  if (key.length < 16) return { error: t("openrouterKeyInvalidFormat") };
  try {
    await verifyOpenRouterKey(key);
  } catch (error) {
    console.error("saveOpenRouterKey verify:", error instanceof Error ? error.message : error);
    return { error: error instanceof OpenRouterError && error.status === 401 ? t("openrouterKeyUnauthorized") : t("openrouterVerifyFailed") };
  }
  try {
    await storeOpenRouterApiKey(user.id, key);
  } catch (error) {
    console.error("saveOpenRouterKey:", error instanceof Error ? error.message : error);
    return { error: notMigrated(error) ? t("openrouterMigration") : t("keySaveFailed") };
  }
  revalidatePath("/settings");
  revalidatePath("/");
  return { ok: true };
}

export async function deleteOpenRouterKey(): Promise<{ error?: string; ok?: boolean }> {
  const t = await getTranslations("settings.errors");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  try {
    // I compiti che usavano OpenRouter passano da soli a Gemini (getAiConfig).
    await removeOpenRouterApiKey(user.id);
    await setAiProvider(user.id, "gemini");
  } catch (error) {
    console.error("deleteOpenRouterKey:", error instanceof Error ? error.message : error);
    return { error: t("keyRemoveFailed") };
  }
  revalidatePath("/");
  return { ok: true };
}

export async function saveAnthropicKey(apiKey: string): Promise<{ error?: string; ok?: boolean }> {
  const t = await getTranslations("settings.errors");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const key = apiKey.trim();
  if (key.length < 16) return { error: t("anthropicKeyInvalidFormat") };
  try {
    await verifyAnthropicKey(key);
  } catch (error) {
    console.error("saveAnthropicKey verify:", error instanceof Error ? error.message : error);
    return { error: error instanceof Anthropic.AuthenticationError ? t("anthropicKeyUnauthorized") : t("anthropicVerifyFailed") };
  }
  try {
    await storeAnthropicApiKey(user.id, key);
  } catch (error) {
    console.error("saveAnthropicKey:", error instanceof Error ? error.message : error);
    return { error: notMigrated(error) ? t("anthropicMigration") : t("keySaveFailed") };
  }
  revalidatePath("/settings");
  revalidatePath("/");
  return { ok: true };
}

export async function deleteAnthropicKey(): Promise<{ error?: string; ok?: boolean }> {
  const t = await getTranslations("settings.errors");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  try {
    // I compiti che usavano Anthropic passano da soli a un altro provider configurato (getAiConfig).
    await removeAnthropicApiKey(user.id);
    // Only if the saved provider was Anthropic: tasks without a stored route keep their provider otherwise.
    await supabase.from("profiles").update({ ai_provider: "gemini" }).eq("id", user.id).eq("ai_provider", "anthropic");
  } catch (error) {
    console.error("deleteAnthropicKey:", error instanceof Error ? error.message : error);
    return { error: t("keyRemoveFailed") };
  }
  revalidatePath("/");
  return { ok: true };
}

/** Provider e modello predefiniti per la chat del coach o per l'analisi delle corse. */
export async function saveAiRoute(task: AiTask, provider: AiProvider, model: string): Promise<{ error?: string; ok?: boolean }> {
  const t = await getTranslations("settings.errors");
  if (task !== "chat" && task !== "analysis") return { error: t("invalidTask") };
  if (provider !== "gemini" && provider !== "openrouter" && provider !== "anthropic") return { error: t("invalidProvider") };
  const chosen = model.trim();
  const validModel = provider === "gemini" ? isGeminiModelId(chosen) : provider === "anthropic" ? isAnthropicModelId(chosen) : isOpenRouterModel(chosen);
  if (!validModel) return { error: t("invalidModel") };
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: credential, error: credentialError } = await supabase
    .from(provider === "gemini" ? "user_ai_credentials" : provider === "anthropic" ? "user_anthropic_credentials" : "user_openrouter_credentials")
    .select("user_id")
    .eq("user_id", user.id)
    .maybeSingle<{ user_id: string }>();
  if (credentialError) return { error: notMigrated(credentialError) ? t(provider === "anthropic" ? "anthropicMigration" : "openrouterMigration") : t("modelSaveFailed") };
  if (!credential) return { error: t("addKeyFirst", { provider: provider === "gemini" ? "Gemini" : provider === "anthropic" ? "Anthropic" : "OpenRouter" }) };
  try {
    await setAiRoute(user.id, task, { provider, [provider]: chosen });
  } catch (error) {
    console.error("saveAiRoute:", error instanceof Error ? error.message : error);
    return { error: notMigrated(error) ? t("routingMigration") : t("modelSaveFailed") };
  }
  revalidatePath("/");
  return { ok: true };
}

export async function setHeatAdjust(enabled: boolean): Promise<{ error?: string }> {
  const t = await getTranslations("settings.errors");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { error } = await supabase.from("profiles").update({ heat_adjust: Boolean(enabled) }).eq("id", user.id);
  if (error) return { error: t("heatNotSaved") };
  revalidatePath("/", "layout");
  return {};
}
