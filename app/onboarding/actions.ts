"use server";

import { redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";
import { parseDecimal, parseDuration } from "@/lib/format";
import { verifyGeminiApiKey } from "@/lib/ai/gemini";
import { OpenRouterError, verifyOpenRouterKey } from "@/lib/ai/openrouter";
import { setAiProvider, storeAnthropicApiKey, storeGeminiApiKey, storeOpenRouterApiKey } from "@/lib/ai/credentials";
import { verifyAnthropicKey } from "@/lib/ai/anthropic";
import { isAnthropicModelId } from "@/lib/ai/anthropic-models";
import Anthropic from "@anthropic-ai/sdk";
import { generalGoalName } from "@/lib/goals";
import { saveProfileLocale } from "@/lib/profile-locale";
import { getLocale } from "next-intl/server";
import type { Locale } from "@/i18n/config";

export interface OnboardingState { error?: string }

function optionalInt(formData: FormData, key: string): number | null {
  const raw = String(formData.get(key) ?? "").trim();
  if (!raw) return null;
  const number = Number(raw);
  return Number.isFinite(number) ? Math.round(number) : null;
}

export async function completeOnboarding(
  _state: OnboardingState,
  formData: FormData,
): Promise<OnboardingState> {
  const t = await getTranslations("onboarding.errors");
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/login");

  const max_hr = optionalInt(formData, "max_hr");
  const resting_hr = optionalInt(formData, "resting_hr");
  if (max_hr != null && (max_hr < 100 || max_hr > 240)) return { error: t("maxHr") };
  if (resting_hr != null && (resting_hr < 30 || resting_hr > 120)) return { error: t("restingHr") };
  if (max_hr != null && resting_hr != null && max_hr <= resting_hr) {
    return { error: t("hrOrder") };
  }

  const birthdate = String(formData.get("birthdate") ?? "").trim() || null;

  // Everything is validated before writing: an error doesn't leave keys or goal half-saved.
  const goalKind = String(formData.get("goal_kind") ?? "none");
  let goal: { distance_m: number; race_name: string; race_date: string | null; target_time_s: number | null } | null = null;
  if (goalKind === "race" || goalKind === "improve") {
    const distanceKm = parseDecimal(String(formData.get("distance_km") ?? "").trim());
    if (!Number.isFinite(distanceKm) || distanceKm <= 0) return { error: t("distance") };
    const distance_m = Math.round(distanceKm * 1000);
    const targetRaw = String(formData.get("target_time") ?? "").trim();
    const target_time_s = targetRaw ? parseDuration(targetRaw) : null;
    if (targetRaw && !target_time_s) return { error: t("targetTime") };
    if (goalKind === "race") {
      const race_date = String(formData.get("race_date") ?? "").trim();
      if (!race_date) return { error: t("raceDate") };
      const race_name = String(formData.get("race_name") ?? "").trim();
      goal = { distance_m, race_name: race_name || generalGoalName(distance_m), race_date, target_time_s };
    } else {
      // Without a date it's a generic goal (e.g. improve in the half marathon).
      goal = { distance_m, race_name: generalGoalName(distance_m), race_date: null, target_time_s };
    }
  }

  const chosenProvider = String(formData.get("ai_provider") ?? "gemini");
  const provider = chosenProvider === "openrouter" || chosenProvider === "anthropic" ? chosenProvider : "gemini";
  const geminiKey = String(formData.get("gemini_key") ?? "").trim();
  const openRouterKey = String(formData.get("openrouter_key") ?? "").trim();
  const openRouterModel = String(formData.get("openrouter_model") ?? "").trim();
  const anthropicKey = String(formData.get("anthropic_key") ?? "").trim();
  const anthropicModel = String(formData.get("anthropic_model") ?? "").trim();
  if (provider === "anthropic" && anthropicKey) {
    if (anthropicKey.length < 16) return { error: t("anthropicKeyShort") };
    if (!isAnthropicModelId(anthropicModel)) return { error: t("anthropicModel") };
  }
  if (provider === "openrouter" && openRouterKey) {
    if (openRouterKey.length < 16) return { error: t("openrouterKeyShort") };
    if (!/^[a-z0-9][\w.-]*\/[\w.:-]+$/i.test(openRouterModel) || openRouterModel.length > 120) {
      return { error: t("openrouterModel") };
    }
  }

  if (provider === "gemini" && geminiKey) {
    try {
      await verifyGeminiApiKey(geminiKey);
      await storeGeminiApiKey(user.id, geminiKey);
    } catch {
      return { error: t("geminiInvalid") };
    }
  }
  if (provider === "openrouter" && openRouterKey) {
    try {
      await verifyOpenRouterKey(openRouterKey);
    } catch (error) {
      console.error("completeOnboarding openrouter verify:", error instanceof Error ? error.message : error);
      return { error: error instanceof OpenRouterError && error.status === 401 ? t("openrouterInvalid") : t("openrouterVerify") };
    }
    try {
      await storeOpenRouterApiKey(user.id, openRouterKey, openRouterModel);
      await setAiProvider(user.id, "openrouter");
    } catch (error) {
      console.error("completeOnboarding openrouter store:", error instanceof Error ? error.message : error);
      const code = (error as { code?: string } | null)?.code;
      const notMigrated = code === "PGRST202" || code === "42P01" || code === "PGRST205" || code === "42703";
      return { error: notMigrated ? t("openrouterMigration") : t("openrouterSave") };
    }
  }

  if (provider === "anthropic" && anthropicKey) {
    try {
      await verifyAnthropicKey(anthropicKey);
    } catch (error) {
      console.error("completeOnboarding anthropic verify:", error instanceof Error ? error.message : error);
      return { error: error instanceof Anthropic.AuthenticationError ? t("anthropicInvalid") : t("anthropicVerify") };
    }
    try {
      await storeAnthropicApiKey(user.id, anthropicKey, anthropicModel);
      await setAiProvider(user.id, "anthropic");
    } catch (error) {
      console.error("completeOnboarding anthropic store:", error instanceof Error ? error.message : error);
      const code = (error as { code?: string } | null)?.code;
      const notMigrated = code === "PGRST202" || code === "42P01" || code === "PGRST205" || code === "42703";
      return { error: notMigrated ? t("anthropicMigration") : t("anthropicSave") };
    }
  }

  if (goal) {
    await supabase.from("goals").update({ is_active: false }).eq("user_id", user.id);
    const { error } = await supabase.from("goals").insert({ user_id: user.id, ...goal, is_active: true });
    if (error) return { error: error.message };
  }

  const { error } = await supabase.from("profiles").update({
    max_hr,
    resting_hr,
    birthdate,
    onboarding_completed_at: new Date().toISOString(),
  }).eq("id", user.id);
  if (error) return { error: error.message };
  // Whoever never touched the language switcher still gets their current
  // language saved (cookie or browser language) for cron jobs and push.
  await saveProfileLocale(supabase, user.id, (await getLocale()) as Locale);
  // "Connect now": the last step leads to the connections settings.
  redirect(formData.get("after") === "links" ? "/settings?tab=links" : "/");
}
