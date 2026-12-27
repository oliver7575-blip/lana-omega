-- Airbnb guests open their check-in with the Airbnb confirmation code in the address.
alter table public.guest_checkins add column if not exists channel_code text;
create unique index if not exists guest_checkins_channel_code on public.guest_checkins (tenant_id, channel_code) where channel_code is not null;
-- Codes that matched nothing, to stop repeated guessing. The address is stored only as a hash. Server use only.
create table if not exists public.checkin_misses (id bigint generated always as identity primary key, ip_hash text not null, created_at timestamptz not null default now());
create index if not exists checkin_misses_recent on public.checkin_misses (created_at desc);
alter table public.checkin_misses enable row level security;
