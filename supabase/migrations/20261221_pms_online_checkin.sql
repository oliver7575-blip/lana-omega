-- Online (digital) check-in for Omega PMS hotels: one row per reservation, opened by a private link (token).
create table if not exists pms_checkins (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  reservation_id uuid not null references pms_reservations(id) on delete cascade,
  token text not null unique,
  language text,
  sent_at timestamptz,
  sent_via text,
  opened_at timestamptz,
  submitted_at timestamptz,
  full_name text,
  nationality text,
  birth_date date,
  id_type text,
  id_number text,
  arrival_time text,
  adults int,
  children int,
  phone text,
  email text,
  address text,
  id_photo_path text,           -- in the private storage bucket checkin-ids (optional)
  rules_accepted_at timestamptz,
  signature text,               -- the guest's typed name as signature
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (reservation_id)
);
create index if not exists pms_checkins_tenant on pms_checkins (tenant_id, submitted_at desc);

alter table pms_checkins enable row level security;
drop policy if exists pms_checkins_staff on pms_checkins;
create policy pms_checkins_staff on pms_checkins for select using (tenant_id = current_tenant_id());

-- Private bucket for the optional ID / passport photos (served to staff only, through short signed links).
insert into storage.buckets (id, name, public) values ('checkin-ids', 'checkin-ids', false)
on conflict (id) do nothing;
