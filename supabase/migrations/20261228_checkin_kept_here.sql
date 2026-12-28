-- The reservation system refuses changes to this booking (Lodgify, for Airbnb bookings): the guest's contact details are used from here.
alter table public.guest_checkins add column if not exists kept_here boolean not null default false;
