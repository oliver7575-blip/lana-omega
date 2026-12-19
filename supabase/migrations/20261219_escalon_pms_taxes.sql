-- Omega PMS (branch escalon-pms): taxes on the guest bill.
-- Applied to the escalon-pms database 2026-12-19 (revised same day: prices are BEFORE tax — Oliver).
-- Room nights: IVA 16% + ISH 3% (Oaxaca lodging tax) added on top of the rate.
-- Extra charges: IVA 16% added on top. Payments/refunds: no tax.
-- Walk-in reservations: no taxes at all (Oliver, 2026-12-19).
-- On insert, `amount` is the net price; the trigger adds the taxes, so the stored
-- amount is what the guest pays (gross), with iva_amount / ish_amount / tax_amount as parts.
-- Rates per hotel in tenants.booking_config (tax_iva_pct, tax_ish_pct), default 16 / 3.
-- (Bar POS prices are a separate rule: tax-included.)

alter table public.pms_folio_lines
  add column if not exists iva_amount numeric(12,2) not null default 0,
  add column if not exists ish_amount numeric(12,2) not null default 0;

create or replace function public.pms_folio_tax() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  cfg jsonb;
  v_iva numeric;
  v_ish numeric;
begin
  if new.kind not in ('room', 'extra') or new.amount <= 0 or coalesce(new.tax_amount, 0) <> 0 then
    return new;
  end if;
  -- Walk-in reservations are charged without taxes (Oliver, 2026-12-19).
  if exists (select 1 from pms_reservations where id = new.reservation_id and source = 'walk_in') then
    return new;
  end if;
  select booking_config into cfg from tenants where id = new.tenant_id;
  v_iva := coalesce((cfg->>'tax_iva_pct')::numeric, 16);
  v_ish := case when new.kind = 'room' then coalesce((cfg->>'tax_ish_pct')::numeric, 3) else 0 end;
  new.iva_amount := round(new.amount * v_iva / 100, 2);
  new.ish_amount := round(new.amount * v_ish / 100, 2);
  new.tax_amount := new.iva_amount + new.ish_amount;
  new.amount := new.amount + new.tax_amount;
  return new;
end $$;

drop trigger if exists pms_folio_tax on public.pms_folio_lines;
create trigger pms_folio_tax before insert on public.pms_folio_lines
  for each row execute function public.pms_folio_tax();

update public.tenants
   set booking_config = booking_config || '{"tax_iva_pct": 16, "tax_ish_pct": 3}'::jsonb
 where id = 'e0b8e2ec-bfb6-4e30-9880-1abb93ba61c6';

-- Per-channel tax handling (applied as pms_channel_tax): booking_config.channel_tax.<source>.ish_by = 'channel'
-- (Airbnb by default) → no ISH on our bill, the platform pays it. See lib/pms-channel-tax.ts.
create or replace function public.pms_folio_tax() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  cfg jsonb;
  v_iva numeric;
  v_ish numeric;
  v_source text;
begin
  if new.kind not in ('room', 'extra') or new.amount <= 0 or coalesce(new.tax_amount, 0) <> 0 then
    return new;
  end if;
  select source into v_source from pms_reservations where id = new.reservation_id;
  if v_source = 'walk_in' then
    return new;
  end if;
  select booking_config into cfg from tenants where id = new.tenant_id;
  v_iva := coalesce((cfg->>'tax_iva_pct')::numeric, 16);
  v_ish := case when new.kind = 'room' then coalesce((cfg->>'tax_ish_pct')::numeric, 3) else 0 end;
  if coalesce(cfg #>> array['channel_tax', v_source, 'ish_by'], case when v_source = 'airbnb' then 'channel' else 'hotel' end) = 'channel' then
    v_ish := 0;
  end if;
  new.iva_amount := round(new.amount * v_iva / 100, 2);
  new.ish_amount := round(new.amount * v_ish / 100, 2);
  new.tax_amount := new.iva_amount + new.ish_amount;
  new.amount := new.amount + new.tax_amount;
  return new;
end $$;
