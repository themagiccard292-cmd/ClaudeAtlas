-- DZA account schema (Supabase). Every table is row-level-secured: a signed-in user can only ever see and change their own rows.
-- Apply once to a new Supabase project (SQL editor, or the Supabase MCP / CLI). See docs/ACCOUNT-SETUP.md.

-- ---------------------------------------------------------------- devices (the computers linked to an account)
create table if not exists public.devices (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  name        text not null check (char_length(name) between 1 and 60),
  os          text not null default 'unknown' check (char_length(os) <= 20),
  public_key  text not null check (char_length(public_key) between 40 and 64),   -- X25519, base64: encryption key of this computer
  runs_agents boolean not null default false,                                    -- "this computer hosts the account's agents"
  last_seen   timestamptz not null default now(),
  created_at  timestamptz not null default now()
);
create index if not exists devices_user_idx on public.devices (user_id);

-- ---------------------------------------------------------------- agent definitions shared by all of an account's computers
create table if not exists public.agent_defs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  host_device uuid references public.devices(id) on delete set null,            -- the one computer that runs this agent
  data        jsonb not null check (pg_column_size(data) <= 40000),             -- name, job, schedule, tools... (no secrets)
  status      jsonb not null default '{}'::jsonb check (pg_column_size(status) <= 4000),
  updated_at  timestamptz not null default now()
);
create index if not exists agent_defs_user_idx on public.agent_defs (user_id);
create index if not exists agent_defs_host_idx on public.agent_defs (host_device);

-- ---------------------------------------------------------------- relay: end-to-end encrypted messages between an account's computers
-- The server only ever sees ciphertext. Rows are deleted by their reader, and by a clean-up job after 15 minutes.
create table if not exists public.relay (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references auth.users(id) on delete cascade,
  from_device uuid not null references public.devices(id) on delete cascade,
  to_device   uuid not null references public.devices(id) on delete cascade,
  payload     text not null check (char_length(payload) <= 2000000),
  created_at  timestamptz not null default now()
);
create index if not exists relay_to_idx on public.relay (to_device, id);
create index if not exists relay_created_idx on public.relay (created_at);
create index if not exists relay_user_idx on public.relay (user_id);
create index if not exists relay_from_idx on public.relay (from_device);

-- ---------------------------------------------------------------- row level security
alter table public.devices    enable row level security;
alter table public.agent_defs enable row level security;
alter table public.relay      enable row level security;

drop policy if exists devices_own on public.devices;
create policy devices_own on public.devices for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

drop policy if exists agent_defs_own on public.agent_defs;
create policy agent_defs_own on public.agent_defs for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid())
              and (host_device is null or exists (select 1 from public.devices d where d.id = host_device and d.user_id = (select auth.uid()))));

drop policy if exists relay_own on public.relay;
create policy relay_own on public.relay for all to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid())
              and exists (select 1 from public.devices d where d.id = from_device and d.user_id = (select auth.uid()))
              and exists (select 1 from public.devices d where d.id = to_device and d.user_id = (select auth.uid())));

-- Signed-out visitors (the public "anon" key) get nothing at all.
revoke all on public.devices, public.agent_defs, public.relay from anon;
grant select, insert, update, delete on public.devices, public.agent_defs, public.relay to authenticated;

-- ---------------------------------------------------------------- housekeeping: drop undelivered messages after 15 minutes
create extension if not exists pg_cron with schema pg_catalog;
select cron.schedule('dza-relay-cleanup', '* * * * *', $$delete from public.relay where created_at < now() - interval '15 minutes'$$);
