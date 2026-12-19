-- Omega PMS (branch escalon-pms): tax split on the guest bill.
-- Applied to the escalon-pms database 2026-12-19.
-- Prices are tax-included. Room nights carry IVA 16% + ISH 3% (Oaxaca lodging tax);
-- extra charges carry IVA only. Rates per hotel in tenants.booking_config
-- (tax_iva_pct, tax_ish_pct), defaulting to 16 / 3.
--   base = amount / (1 + (iva + ish) / 100);  iva = base * iva%;  ish = the remainder (so the parts add up exactly)

alter table public.pms_folio_lines
  add column if not exists iva_amount numeric(12,2) not null default 0,
  add column if not exists ish_amount numeric(12,2) not null default 0;

create or replace function public.pms_folio_tax() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  cfg jsonb;
  v_iva numeric;
  v_ish numeric;
  v_base numeric;
begin
  if new.kind not in ('room', 'extra') or new.amount <= 0 or coalesce(new.tax_amount, 0) <> 0 then
    return new;
  end if;
  select booking_config into cfg from tenants where id = new.tenant_id;
  v_iva := coalesce((cfg->>'tax_iva_pct')::numeric, 16);
  v_ish := case when new.kind = 'room' then coalesce((cfg->>'tax_ish_pct')::numeric, 3) else 0 end;
  v_base := round(new.amount / (1 + (v_iva + v_ish) / 100), 2);
  new.iva_amount := round(v_base * v_iva / 100, 2);
  new.ish_amount := new.amount - v_base - new.iva_amount;
  new.tax_amount := new.iva_amount + new.ish_amount;
  return new;
end $$;

drop trigger if exists pms_folio_tax on public.pms_folio_lines;
create trigger pms_folio_tax before insert on public.pms_folio_lines
  for each row execute function public.pms_folio_tax();

update public.tenants
   set booking_config = booking_config || '{"tax_iva_pct": 16, "tax_ish_pct": 3}'::jsonb
 where id = 'e0b8e2ec-bfb6-4e30-9880-1abb93ba61c6';
