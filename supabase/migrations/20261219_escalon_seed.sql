-- Escalón starting setup (branch escalon-pms). NOT YET APPLIED.
-- Placeholder names (Oliver will rename later): room types A–D, 2 rooms each, Rooms 1–8.
-- 2 guests per room. Rates: standard (nightly prices), non-refundable -7.5%,
-- weekly -12.5% (7+ nights), monthly -15% (28+ nights).
-- Direct bookings: free cancellation until 5 days before arrival, deposit = 1 night.
--
-- Usage, once the Escalón hotel exists:  select public.pms_seed_escalon('<escalon tenant id>');
-- Safe to run twice (does nothing that already exists).

create or replace function public.pms_seed_escalon(p_tenant uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  t record;
  n int := 0;
begin
  insert into pms_room_types (tenant_id, name, max_adults, max_children, sort_order)
  values (p_tenant, 'A', 2, 0, 1), (p_tenant, 'B', 2, 0, 2), (p_tenant, 'C', 2, 0, 3), (p_tenant, 'D', 2, 0, 4)
  on conflict (tenant_id, name) do nothing;

  for t in select id, sort_order from pms_room_types where tenant_id = p_tenant and name in ('A','B','C','D') order by sort_order loop
    n := (t.sort_order - 1) * 2;
    insert into pms_rooms (tenant_id, room_type_id, name, sort_order)
    values (p_tenant, t.id, 'Room ' || (n + 1), n + 1), (p_tenant, t.id, 'Room ' || (n + 2), n + 2)
    on conflict (tenant_id, name) do nothing;
  end loop;

  insert into pms_rate_plans (tenant_id, name, kind, discount_pct, min_nights, refundable, free_cancel_days, deposit_nights, prepay_full)
  values
    (p_tenant, 'Standard',       'standard',        0,    1,  true,  5,    1, false),
    (p_tenant, 'Non-refundable', 'non_refundable',  7.5,  1,  false, null, 0, true),
    (p_tenant, 'Weekly',         'weekly',          12.5, 7,  true,  5,    1, false),
    (p_tenant, 'Monthly',        'monthly',         15,   28, true,  5,    1, false)
  on conflict (tenant_id, kind) do nothing;

  insert into tenant_integrations (tenant_id, integration_type, status, config)
  values (p_tenant, 'pms_omega', 'connected', '{}'::jsonb)
  on conflict do nothing;
end $$;

revoke all on function public.pms_seed_escalon(uuid) from public, anon, authenticated;
