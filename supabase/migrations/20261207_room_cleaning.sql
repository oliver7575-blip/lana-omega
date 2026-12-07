-- Cleaning module (branch cleaning-panel). Purely additive: two new tables, nothing existing is changed.

create table if not exists public.room_cleaning (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  room_id text not null,               -- the PMS room id (Cloudbeds roomID)
  room_name text,
  status text not null default 'clean' check (status in ('dirty', 'clean')),
  status_at timestamptz not null default now(),
  status_by text,
  service_date date,                   -- a stayover room that gets cleaned on this day
  note text,
  ready_notified_reservation text,     -- the arriving booking already told "your room is ready"
  ready_notified_at timestamptz,
  unique (tenant_id, room_id)
);
alter table public.room_cleaning enable row level security;
create policy room_cleaning_tenant_isolation on public.room_cleaning for all
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

create table if not exists public.room_cleaning_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  room_id text not null,
  room_name text,
  event_type text not null,
  detail text,
  created_at timestamptz not null default now()
);
create index if not exists room_cleaning_events_tenant_created on public.room_cleaning_events (tenant_id, created_at desc);
alter table public.room_cleaning_events enable row level security;
create policy room_cleaning_events_tenant_isolation on public.room_cleaning_events for all
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

-- Live updates in the panel (applied 2026-12-07).
alter publication supabase_realtime add table public.room_cleaning;

-- A scheduled stay-over clean skipped for one day (applied 2026-12-07).
alter table public.room_cleaning add column if not exists skip_date date;
