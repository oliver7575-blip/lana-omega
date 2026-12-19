-- Omega PMS (branch escalon-pms): Lana in the Booking.com / Airbnb / Expedia chat via Channex Messages.
-- Additive only. Must also be applied to lana-omega's database before this branch is merged to main.

-- New conversation channel: the OTA's own chat ("ota").
alter table public.conversations drop constraint if exists conversations_channel_check;
alter table public.conversations add constraint conversations_channel_check
  check (channel = any (array['whatsapp', 'widget', 'email', 'instagram', 'ota']));

-- One row per Channex message thread: which booking, OTA and Omega conversation it belongs to.
create table if not exists public.pms_channex_threads (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  thread_id text not null,                 -- Channex message_thread_id
  booking_id text,                         -- Channex booking id (null for Airbnb inquiries)
  provider text,                           -- BookingCom / Airbnb / Expedia
  reservation_id uuid references public.pms_reservations(id) on delete set null,
  guest_id uuid references public.guests(id) on delete set null,
  conversation_id uuid references public.conversations(id) on delete set null,
  welcome_sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (tenant_id, thread_id)
);
create index if not exists pms_channex_threads_booking on public.pms_channex_threads (tenant_id, booking_id);
create index if not exists pms_channex_threads_conversation on public.pms_channex_threads (conversation_id);
alter table public.pms_channex_threads enable row level security;
drop policy if exists pms_channex_threads_tenant_isolation on public.pms_channex_threads;
create policy pms_channex_threads_tenant_isolation on public.pms_channex_threads for all
  using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

-- Duplicate deliveries: messages_tenant_external_id_uniq (tenant_id, external_id) already exists;
-- a guest message is stored with external_id = 'cx:' + Channex message id.
