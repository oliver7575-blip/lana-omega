-- Escalón PMS: a rate plan's own price / restrictions per room type and night (override the room type's),
-- max stay, and a "breakfast" plan kind (Channex certification).
create table if not exists pms_plan_rates (
  tenant_id uuid not null references tenants(id) on delete cascade,
  rate_plan_id uuid not null references pms_rate_plans(id) on delete cascade,
  room_type_id uuid not null references pms_room_types(id) on delete cascade,
  night date not null,
  price numeric, min_stay int, max_stay int, closed boolean, closed_to_arrival boolean, closed_to_departure boolean,
  updated_at timestamptz not null default now(),
  primary key (rate_plan_id, room_type_id, night));
create index if not exists pms_plan_rates_tenant_night on pms_plan_rates (tenant_id, night);
alter table pms_plan_rates enable row level security;
drop policy if exists pms_plan_rates_tenant on pms_plan_rates;
create policy pms_plan_rates_tenant on pms_plan_rates for all using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());
alter table pms_rates add column if not exists max_stay int;
alter table pms_rate_plans drop constraint if exists pms_rate_plans_kind_check;
alter table pms_rate_plans add constraint pms_rate_plans_kind_check check (kind = any (array['standard','non_refundable','weekly','monthly','breakfast']));
