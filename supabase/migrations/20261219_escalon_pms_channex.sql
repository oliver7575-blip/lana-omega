-- Omega PMS (branch escalon-pms): Channex sync bookkeeping.
-- Applied to the escalon-pms database 2026-12-19.

-- Every booking revision received from Channex, stored raw before it is acknowledged
-- (Channex strips guest contact details after the ack). Idempotent on revision_id.
create table if not exists public.pms_channex_revisions (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  revision_id text not null,
  booking_id text,
  status text,                  -- new / modified / cancelled (Channex)
  ota_name text,
  ota_reservation_code text,
  payload jsonb not null,
  result text not null default 'pending' check (result in ('pending', 'applied', 'failed', 'ignored')),
  error text,
  reservation_ids uuid[] not null default '{}',
  acked boolean not null default false,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (tenant_id, revision_id)
);
create index if not exists pms_channex_revisions_recent on public.pms_channex_revisions (tenant_id, received_at desc);
alter table public.pms_channex_revisions enable row level security;
create policy pms_channex_revisions_tenant_isolation on public.pms_channex_revisions for all
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

-- Sync log (setup, availability/price pushes, booking pulls) shown on PMS → Channels.
create table if not exists public.pms_channex_log (
  id bigint generated always as identity primary key,
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  kind text not null,           -- setup / ari / pull / webhook
  ok boolean not null,
  detail text,
  created_at timestamptz not null default now()
);
create index if not exists pms_channex_log_recent on public.pms_channex_log (tenant_id, created_at desc);
alter table public.pms_channex_log enable row level security;
create policy pms_channex_log_tenant_isolation on public.pms_channex_log for all
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

create index if not exists pms_reservations_channex on public.pms_reservations (tenant_id, channex_booking_id);
