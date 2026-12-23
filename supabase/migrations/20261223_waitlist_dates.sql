-- Waitlist calendar: real arrival/departure dates (date_requested stays as the guest's own words).
alter table public.waitlist_entries add column if not exists check_in date, add column if not exists check_out date;
create index if not exists waitlist_entries_tenant_check_in on public.waitlist_entries (tenant_id, check_in);
alter table public.waitlist_entries alter column email drop not null, alter column phone drop not null;
