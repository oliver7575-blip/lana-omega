-- Omega PMS (branch escalon-pms): several rooms booked together on the booking page.
-- Each room is its own reservation; they share group_code (= the first room's code), and one
-- Stripe payment is split over them. Applied to the escalon-pms database 2026-12-19.
alter table public.pms_reservations add column if not exists group_code text;
create index if not exists pms_reservations_group on public.pms_reservations (tenant_id, group_code) where group_code is not null;
