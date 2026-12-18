-- Omega's own PMS (branch escalon-pms), phase 1: core schema.
-- Purely additive: new pms_* tables only, nothing existing is changed.
-- NOT YET APPLIED.

-- Room types (Escalón: 4 types) -------------------------------------------
create table if not exists public.pms_room_types (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  description text,
  max_adults int not null default 2,
  max_children int not null default 0,
  photos text[] not null default '{}',
  sort_order int not null default 0,
  active boolean not null default true,
  channex_room_type_id text,
  created_at timestamptz not null default now(),
  unique (tenant_id, name)
);

-- Physical rooms (Escalón: 8) -------------------------------------------------
create table if not exists public.pms_rooms (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  room_type_id uuid not null references public.pms_room_types(id) on delete restrict,
  name text not null,
  sort_order int not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (tenant_id, name)
);

-- Rate plans ---------------------------------------------------------------
-- kind = 'standard' holds the nightly prices (pms_rates).
-- The others are derived from standard: price = standard * (1 - discount_pct/100),
-- and only sell when the stay is at least min_nights.
--   non_refundable: full prepayment, no refund
--   weekly:  min_nights 7
--   monthly: min_nights 28
create table if not exists public.pms_rate_plans (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  name text not null,
  kind text not null check (kind in ('standard', 'non_refundable', 'weekly', 'monthly')),
  discount_pct numeric(5,2) not null default 0 check (discount_pct >= 0 and discount_pct < 100),
  min_nights int not null default 1,
  -- Cancellation & deposit (direct bookings). Escalón standard: free cancellation
  -- until 5 days before arrival, deposit = 1 night at booking.
  refundable boolean not null default true,
  free_cancel_days int,                 -- null = no free cancellation
  deposit_nights int not null default 1,
  prepay_full boolean not null default false,
  currency text not null default 'MXN',
  active boolean not null default true,
  channex_rate_plan_ids jsonb not null default '{}'::jsonb,  -- per room type: { "<room_type_id>": "<channex id>" }
  created_at timestamptz not null default now(),
  unique (tenant_id, kind)
);

-- Nightly prices and restrictions per room type (standard plan) ----------------
create table if not exists public.pms_rates (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  room_type_id uuid not null references public.pms_room_types(id) on delete cascade,
  night date not null,
  price numeric(12,2),                  -- tax included, MXN
  min_stay int not null default 1,
  closed boolean not null default false,
  closed_to_arrival boolean not null default false,
  closed_to_departure boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (room_type_id, night)
);
create index if not exists pms_rates_tenant_night on public.pms_rates (tenant_id, night);

-- Reservations -----------------------------------------------------------------
create table if not exists public.pms_reservations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  code text not null,                   -- short human confirmation number
  status text not null default 'confirmed'
    check (status in ('confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show')),
  source text not null default 'direct'
    check (source in ('direct', 'walk_in', 'phone', 'booking_com', 'airbnb', 'expedia', 'other')),
  channel_booking_id text,              -- OTA's own number
  channex_booking_id text,
  rate_plan_id uuid references public.pms_rate_plans(id) on delete set null,
  check_in date not null,
  check_out date not null,
  adults int not null default 1,
  children int not null default 0,
  guest_name text not null,
  guest_email text,
  guest_phone text,
  guest_country text,
  estimated_arrival time,
  notes text,
  total numeric(12,2) not null default 0,   -- tax included
  currency text not null default 'MXN',
  ota_collects boolean not null default false,  -- OTA-paid: never request payment
  cancelled_at timestamptz,
  checked_in_at timestamptz,
  checked_out_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (check_out > check_in),
  unique (tenant_id, code)
);
create index if not exists pms_reservations_tenant_dates on public.pms_reservations (tenant_id, check_in, check_out);
create index if not exists pms_reservations_channel on public.pms_reservations (tenant_id, channel_booking_id);
create index if not exists pms_reservations_phone on public.pms_reservations (tenant_id, guest_phone);

-- Rooms booked per reservation (a booking can hold several rooms) ------------
create table if not exists public.pms_reservation_rooms (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  reservation_id uuid not null references public.pms_reservations(id) on delete cascade,
  room_type_id uuid not null references public.pms_room_types(id) on delete restrict,
  room_id uuid references public.pms_rooms(id) on delete set null,   -- null = not yet assigned
  price_total numeric(12,2) not null default 0
);

-- One row per room-type unit per night: the hard stop against overbooking.
-- Each booked room holds one "slot" per night; slot_no runs 1..(rooms of that type),
-- so the unique constraint makes selling more units than exist impossible.
create table if not exists public.pms_room_nights (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  room_type_id uuid not null references public.pms_room_types(id) on delete restrict,
  night date not null,
  slot_no int not null,
  reservation_room_id uuid not null references public.pms_reservation_rooms(id) on delete cascade,
  primary key (room_type_id, night, slot_no)
);
create index if not exists pms_room_nights_res on public.pms_room_nights (reservation_room_id);

-- A physical room can hold only one assigned booking per night.
create table if not exists public.pms_room_assignments (
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  room_id uuid not null references public.pms_rooms(id) on delete cascade,
  night date not null,
  reservation_room_id uuid not null references public.pms_reservation_rooms(id) on delete cascade,
  primary key (room_id, night)
);

-- Guest bill -----------------------------------------------------------------
create table if not exists public.pms_folio_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  reservation_id uuid not null references public.pms_reservations(id) on delete cascade,
  kind text not null check (kind in ('room', 'pos', 'extra', 'payment', 'refund', 'adjustment')),
  description text not null,
  amount numeric(12,2) not null,        -- charges positive, payments/refunds negative; tax included
  tax_amount numeric(12,2) not null default 0,  -- IVA portion of amount
  method text,                          -- payments: cash / card / transfer / stripe / ota
  pos_charge_id uuid,                   -- link to pos_charges when posted from the bar
  night date,
  voided boolean not null default false,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists pms_folio_lines_res on public.pms_folio_lines (reservation_id);

-- Audit trail ------------------------------------------------------------------
create table if not exists public.pms_reservation_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  reservation_id uuid not null references public.pms_reservations(id) on delete cascade,
  event_type text not null,
  detail text,
  by_whom text,
  created_at timestamptz not null default now()
);

-- RLS: tenant isolation on every table -----------------------------------------
do $$
declare t text;
begin
  foreach t in array array['pms_room_types','pms_rooms','pms_rate_plans','pms_rates','pms_reservations',
    'pms_reservation_rooms','pms_room_nights','pms_room_assignments','pms_folio_lines','pms_reservation_events']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy %I on public.%I for all using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id())',
      t || '_tenant_isolation', t);
  end loop;
end $$;

-- Allow the new integration types: 'pms_omega' (this PMS) and 'channel_channex' (phase 3).
alter table public.tenant_integrations drop constraint if exists tenant_integrations_integration_type_check;
alter table public.tenant_integrations add constraint tenant_integrations_integration_type_check
  check (integration_type = any (array['whatsapp','instagram','email','pms_cloudbeds','pms_lodgify',
    'transcription_deepgram','costs_anthropic','pms_omega','channel_channex']));
