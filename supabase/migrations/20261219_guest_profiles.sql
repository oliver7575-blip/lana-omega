-- Guest profiles: one record per guest across stays (Omega PMS). Matched by phone (last 10 digits) or email.
create table if not exists guest_profiles (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  name text not null,
  email text,
  phone text,
  phone_key text generated always as (nullif(right(regexp_replace(coalesce(phone, ''), '\D', '', 'g'), 10), '')) stored,
  country text,
  language text,
  preferences text,
  notes text,
  tags text[] not null default '{}',
  vip boolean not null default false,
  do_not_rebook boolean not null default false,
  merged_into uuid references guest_profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists guest_profiles_phone on guest_profiles (tenant_id, phone_key) where merged_into is null;
create index if not exists guest_profiles_email on guest_profiles (tenant_id, lower(email)) where merged_into is null;
create index if not exists guest_profiles_name on guest_profiles (tenant_id, lower(name));
alter table guest_profiles enable row level security;
drop policy if exists guest_profiles_tenant on guest_profiles;
create policy guest_profiles_tenant on guest_profiles for all using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

alter table pms_reservations add column if not exists profile_id uuid references guest_profiles(id) on delete set null;
create index if not exists pms_reservations_profile on pms_reservations (profile_id);
alter table guests add column if not exists profile_id uuid references guest_profiles(id) on delete set null;

-- Find (or create) the profile for a guest: phone first, then email. Placeholder phones (N/A, OTA keys) never match.
create or replace function pms_profile_for(p_tenant uuid, p_name text, p_email text, p_phone text, p_country text)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_key text := nullif(right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10), '');
  v_email text := nullif(lower(trim(coalesce(p_email, ''))), '');
  v_id uuid;
begin
  if v_key is not null and length(v_key) < 8 then v_key := null; end if;
  if v_email is not null and (v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or v_email ~ '(guest\.booking\.com|airbnb\.com|expediapartnercentral|m\.expediapartnercentral)') then
    -- OTA relay addresses change per booking: never use them to match.
    v_email := null;
  end if;
  if v_key is not null then
    select id into v_id from guest_profiles where tenant_id = p_tenant and phone_key = v_key and merged_into is null order by created_at limit 1;
  end if;
  if v_id is null and v_email is not null then
    select id into v_id from guest_profiles where tenant_id = p_tenant and lower(email) = v_email and merged_into is null order by created_at limit 1;
  end if;
  if v_id is null then
    insert into guest_profiles (tenant_id, name, email, phone, country)
    values (p_tenant, coalesce(nullif(trim(p_name), ''), 'Guest'), nullif(trim(coalesce(p_email, '')), ''), case when v_key is not null then trim(p_phone) end, nullif(trim(coalesce(p_country, '')), ''))
    returning id into v_id;
  else
    update guest_profiles set
      email = coalesce(email, nullif(trim(coalesce(p_email, '')), '')),
      phone = coalesce(phone, case when v_key is not null then trim(p_phone) end),
      country = coalesce(country, nullif(trim(coalesce(p_country, '')), '')),
      updated_at = now()
    where id = v_id and (email is null or phone is null or country is null);
  end if;
  return v_id;
end $$;

create or replace function pms_reservation_profile() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if new.profile_id is null
     or (tg_op = 'UPDATE' and (new.guest_phone is distinct from old.guest_phone or new.guest_email is distinct from old.guest_email) and new.profile_id = old.profile_id
         and not exists (select 1 from guest_profiles g where g.id = new.profile_id and (g.phone_key = nullif(right(regexp_replace(coalesce(new.guest_phone, ''), '\D', '', 'g'), 10), '') or lower(g.email) = lower(new.guest_email)))) then
    new.profile_id := pms_profile_for(new.tenant_id, new.guest_name, new.guest_email, new.guest_phone, new.guest_country);
  end if;
  return new;
end $$;
drop trigger if exists pms_reservation_profile on pms_reservations;
create trigger pms_reservation_profile before insert or update of guest_phone, guest_email, profile_id on pms_reservations
  for each row execute function pms_reservation_profile();

-- Existing reservations get their profile.
update pms_reservations set profile_id = pms_profile_for(tenant_id, guest_name, guest_email, guest_phone, guest_country) where profile_id is null;

-- Merge two profiles (applied as migration guest_profiles_merge).
create or replace function pms_merge_profiles(p_tenant uuid, p_keep uuid, p_drop uuid)
returns void language plpgsql security definer set search_path = public as $$
declare k guest_profiles; d guest_profiles;
begin
  if p_keep = p_drop then raise exception 'Choose two different guests'; end if;
  select * into k from guest_profiles where id = p_keep and tenant_id = p_tenant and merged_into is null for update;
  select * into d from guest_profiles where id = p_drop and tenant_id = p_tenant and merged_into is null for update;
  if k.id is null or d.id is null then raise exception 'Guest not found'; end if;
  update pms_reservations set profile_id = p_keep where profile_id = p_drop and tenant_id = p_tenant;
  update guests set profile_id = p_keep where profile_id = p_drop and tenant_id = p_tenant;
  update guest_profiles set
    email = coalesce(k.email, d.email), phone = coalesce(k.phone, d.phone), country = coalesce(k.country, d.country),
    language = coalesce(k.language, d.language),
    preferences = nullif(concat_ws(E'\n', k.preferences, case when d.preferences is distinct from k.preferences then d.preferences end), ''),
    notes = nullif(concat_ws(E'\n', k.notes, case when d.notes is distinct from k.notes then d.notes end), ''),
    tags = array(select distinct unnest(k.tags || d.tags)), vip = k.vip or d.vip, do_not_rebook = k.do_not_rebook or d.do_not_rebook, updated_at = now()
  where id = p_keep;
  update guest_profiles set merged_into = p_keep, updated_at = now() where id = p_drop;
  update guest_profiles set merged_into = p_keep where merged_into = p_drop;
end $$;
