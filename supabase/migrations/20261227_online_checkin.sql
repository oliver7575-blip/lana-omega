-- Online check-in: one private link per reservation, and what the guest filled in.
create table if not exists public.guest_checkins (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  reservation_id text not null,
  token text not null unique,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  submit_count integer not null default 0,
  full_name text,
  email text,
  phone text,
  country text,
  arrival_time text,
  language text,
  -- What the booking held before the guest's first answer, so nothing is lost.
  previous jsonb,
  pms_error text,
  unique (tenant_id, reservation_id)
);
alter table public.guest_checkins enable row level security;
-- Staff may read their own hotel's rows; only the server writes.
create policy guest_checkins_read on public.guest_checkins for select using (tenant_id = current_tenant_id());
