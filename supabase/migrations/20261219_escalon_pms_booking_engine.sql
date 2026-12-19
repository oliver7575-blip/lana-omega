-- Omega PMS (branch escalon-pms): booking engine. Applied to the escalon-pms database 2026-12-19.
-- A booking made on the public booking page holds its rooms as 'pending_payment' until Stripe
-- reports the deposit / prepayment paid (then 'confirmed'); unpaid holds are released after 40 min.
alter table public.pms_reservations drop constraint if exists pms_reservations_status_check;
alter table public.pms_reservations add constraint pms_reservations_status_check
  check (status in ('pending_payment', 'confirmed', 'checked_in', 'checked_out', 'cancelled', 'no_show'));

create or replace function public.pms_expire_pending(p_tenant uuid, p_minutes int default 40)
returns int language plpgsql security definer set search_path = public as $$
declare r record; n int := 0;
begin
  for r in select id from pms_reservations
            where tenant_id = p_tenant and status = 'pending_payment'
              and created_at < now() - make_interval(mins => p_minutes)
              and not exists (select 1 from pms_folio_lines l where l.reservation_id = pms_reservations.id and l.kind = 'payment' and not l.voided)
  loop
    perform pms_cancel_reservation(p_tenant, r.id, 'Booking engine · not paid in time');
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function public.pms_expire_pending(uuid, int) from public, anon, authenticated;
