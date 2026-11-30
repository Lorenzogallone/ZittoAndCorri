-- Anthropic (Claude, direct API) as the third AI provider, alongside Gemini and OpenRouter.
--
-- 1. Personal Anthropic key (encrypted in Vault like the Gemini and OpenRouter ones),
--    with the model saved next to it (task routing lives in profiles.ai_routing, 0024).
-- 2. The provider checks on profiles.ai_provider and ai_usage_events.provider accept 'anthropic'.
--
-- Idempotent: it can be run more than once.

-- ── 1. Credentials ───────────────────────────────────────────────────────────

create table if not exists public.user_anthropic_credentials (
  user_id         uuid primary key references auth.users on delete cascade,
  vault_secret_id uuid not null,
  last_four       text not null check (char_length(last_four) = 4),
  -- Chosen model, e.g. "claude-opus-5-5".
  model           text,
  verified_at     timestamptz not null,
  updated_at      timestamptz not null default now()
);

alter table public.user_anthropic_credentials enable row level security;
drop policy if exists "own anthropic credential metadata" on public.user_anthropic_credentials;
create policy "own anthropic credential metadata" on public.user_anthropic_credentials
  for select using (auth.uid() = user_id);

create or replace function public.admin_set_anthropic_credential(
  p_user_id uuid,
  p_secret text,
  p_last_four text,
  p_model text
) returns void
language plpgsql security definer set search_path = public, vault as $$
declare
  v_secret_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'not authorized';
  end if;
  if p_secret is null or char_length(trim(p_secret)) < 16 then
    raise exception 'invalid secret';
  end if;

  select vault_secret_id into v_secret_id
  from public.user_anthropic_credentials where user_id = p_user_id;

  if v_secret_id is null then
    select vault.create_secret(
      p_secret,
      'anthropic:' || p_user_id::text,
      'Anthropic API key personale di ZittoAndCorri'
    ) into v_secret_id;
  else
    perform vault.update_secret(v_secret_id, p_secret);
  end if;

  insert into public.user_anthropic_credentials (
    user_id, vault_secret_id, last_four, model, verified_at, updated_at
  ) values (
    p_user_id, v_secret_id, p_last_four, p_model, now(), now()
  )
  on conflict (user_id) do update set
    vault_secret_id = excluded.vault_secret_id,
    last_four = excluded.last_four,
    model = coalesce(excluded.model, public.user_anthropic_credentials.model),
    verified_at = excluded.verified_at,
    updated_at = excluded.updated_at;
end; $$;

create or replace function public.admin_get_anthropic_credential(p_user_id uuid)
returns text
language plpgsql security definer set search_path = public, vault as $$
declare
  v_secret text;
begin
  if auth.role() <> 'service_role' then
    raise exception 'not authorized';
  end if;
  select v.decrypted_secret into v_secret
  from public.user_anthropic_credentials c
  join vault.decrypted_secrets v on v.id = c.vault_secret_id
  where c.user_id = p_user_id;
  return v_secret;
end; $$;

create or replace function public.admin_delete_anthropic_credential(p_user_id uuid)
returns void
language plpgsql security definer set search_path = public, vault as $$
declare
  v_secret_id uuid;
begin
  if auth.role() <> 'service_role' then
    raise exception 'not authorized';
  end if;
  delete from public.user_anthropic_credentials
  where user_id = p_user_id
  returning vault_secret_id into v_secret_id;
  if v_secret_id is not null then
    delete from vault.secrets where id = v_secret_id;
  end if;
end; $$;

revoke all on function public.admin_set_anthropic_credential(uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.admin_get_anthropic_credential(uuid) from public, anon, authenticated;
revoke all on function public.admin_delete_anthropic_credential(uuid) from public, anon, authenticated;

-- ── 2. Provider checks ───────────────────────────────────────────────────────

alter table public.profiles drop constraint if exists profiles_ai_provider_check;
alter table public.profiles
  add constraint profiles_ai_provider_check
  check (ai_provider in ('gemini', 'openrouter', 'anthropic'));

-- ai_usage_events exists from migration 0024; guarded so this one also runs without it.
do $$
begin
  if to_regclass('public.ai_usage_events') is not null then
    alter table public.ai_usage_events drop constraint if exists ai_usage_events_provider_check;
    alter table public.ai_usage_events
      add constraint ai_usage_events_provider_check
      check (provider in ('gemini', 'openrouter', 'anthropic'));
  end if;
end $$;
