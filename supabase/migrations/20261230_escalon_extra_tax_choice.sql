-- Escalón: staff choose IVA / ISH on an extra charge. A line whose taxes were chosen by hand is left alone by the tax trigger.
alter table public.pms_folio_lines add column if not exists tax_manual boolean not null default false;

create or replace function public.pms_folio_tax()
 returns trigger
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  cfg jsonb;
  v_iva numeric;
  v_ish numeric;
  v_source text;
begin
  if new.tax_manual or new.kind not in ('room', 'extra') or new.amount <= 0 or coalesce(new.tax_amount, 0) <> 0 then
    return new;
  end if;
  select source into v_source from pms_reservations where id = new.reservation_id;
  -- Walk-in reservations are charged without taxes (Oliver, 2026-12-19).
  if v_source = 'walk_in' then
    return new;
  end if;
  select booking_config into cfg from tenants where id = new.tenant_id;
  v_iva := coalesce((cfg->>'tax_iva_pct')::numeric, 16);
  v_ish := case when new.kind = 'room' then coalesce((cfg->>'tax_ish_pct')::numeric, 3) else 0 end;
  -- ISH collected and paid to the state by the channel (Airbnb by default): not on our bill.
  if coalesce(cfg #>> array['channel_tax', v_source, 'ish_by'], case when v_source = 'airbnb' then 'channel' else 'hotel' end) = 'channel' then
    v_ish := 0;
  end if;
  new.iva_amount := round(new.amount * v_iva / 100, 2);
  new.ish_amount := round(new.amount * v_ish / 100, 2);
  new.tax_amount := new.iva_amount + new.ish_amount;
  new.amount := new.amount + new.tax_amount;
  return new;
end $function$;
