-- Omega PMS (branch escalon-pms): move a booking to another room / room type / dates
-- (calendar drag & drop). Applied to the escalon-pms database 2026-12-19.
-- p_room null = leave unassigned in p_type. The stay length is kept.
-- Price: p_mode 'keep' (same room price before tax), 'recalc' (rates of the new type and dates,
-- with the booking's rate plan discount) or 'custom' (p_net = new room price before tax).
-- Old room lines are voided and new ones written (taxes added by pms_folio_tax, walk-ins tax-free).

create or replace function public.pms_move_reservation(
  p_tenant uuid, p_res uuid, p_type uuid, p_room uuid, p_check_in date, p_mode text, p_net numeric, p_by text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_res record;
  v_rr record;
  v_plan record;
  v_type_name text;
  v_nights int;
  v_in date;
  v_out date;
  v_units int;
  v_night date;
  v_slot int;
  v_price numeric;
  v_sum numeric := 0;
  v_net numeric;
  v_line numeric;
  v_i int := 0;
  v_total numeric;
  v_room_name text;
begin
  select * into v_res from pms_reservations where id = p_res and tenant_id = p_tenant for update;
  if not found then raise exception 'Reservation not found'; end if;
  if v_res.status not in ('confirmed', 'checked_in') then raise exception 'Reservation is %', replace(v_res.status, '_', ' '); end if;
  select * into v_rr from pms_reservation_rooms where reservation_id = p_res order by id limit 1;
  if (select count(*) from pms_reservation_rooms where reservation_id = p_res) > 1 then
    raise exception 'Bookings with several rooms cannot be moved by dragging yet';
  end if;

  v_nights := v_res.check_out - v_res.check_in;
  v_in := coalesce(p_check_in, v_res.check_in);
  v_out := v_in + v_nights;
  if v_res.status = 'checked_in' and v_in <> v_res.check_in then
    raise exception 'The guest is checked in — only the room can change, not the dates';
  end if;

  select name into v_type_name from pms_room_types where id = p_type and tenant_id = p_tenant and active;
  if v_type_name is null then raise exception 'Unknown room type'; end if;
  if p_room is not null and not exists (select 1 from pms_rooms where id = p_room and tenant_id = p_tenant and room_type_id = p_type and active) then
    raise exception 'That room is not of type %', v_type_name;
  end if;
  select * into v_plan from pms_rate_plans where id = v_res.rate_plan_id;

  -- Lock both room types (in a fixed order, so two moves never wait on each other).
  perform pg_advisory_xact_lock(hashtext('pms:' || least(v_rr.room_type_id, p_type)::text));
  if p_type <> v_rr.room_type_id then
    perform pg_advisory_xact_lock(hashtext('pms:' || greatest(v_rr.room_type_id, p_type)::text));
  end if;

  -- Price before tax.
  if p_mode = 'keep' then
    select coalesce(sum(amount - tax_amount), 0) into v_net from pms_folio_lines
     where reservation_id = p_res and kind = 'room' and not voided;
  elsif p_mode = 'recalc' then
    for v_night in select generate_series(v_in, v_out - 1, interval '1 day')::date loop
      select price into v_price from pms_rates where room_type_id = p_type and night = v_night;
      if v_price is null then raise exception 'No price set for % on %', v_type_name, v_night; end if;
      v_sum := v_sum + v_price;
    end loop;
    v_net := round(v_sum * (1 - coalesce(v_plan.discount_pct, 0) / 100), 2);
  elsif p_mode = 'custom' then
    if p_net is null or p_net < 0 then raise exception 'Enter the new price'; end if;
    v_net := round(p_net, 2);
  else
    raise exception 'Pick how to price the move';
  end if;

  -- Release the old nights, then take the new ones.
  delete from pms_room_nights where reservation_room_id = v_rr.id;
  delete from pms_room_assignments where reservation_room_id = v_rr.id;
  select count(*) into v_units from pms_rooms where tenant_id = p_tenant and room_type_id = p_type and active;

  for v_night in select generate_series(v_in, v_out - 1, interval '1 day')::date loop
    select min(s) into v_slot from generate_series(1, v_units) s
     where not exists (select 1 from pms_room_nights n where n.room_type_id = p_type and n.night = v_night and n.slot_no = s);
    if v_slot is null then raise exception 'No % room free on %', v_type_name, v_night; end if;
    insert into pms_room_nights (tenant_id, room_type_id, night, slot_no, reservation_room_id)
    values (p_tenant, p_type, v_night, v_slot, v_rr.id);
    if p_room is not null then
      begin
        insert into pms_room_assignments (tenant_id, room_id, night, reservation_room_id) values (p_tenant, p_room, v_night, v_rr.id);
      exception when unique_violation then
        select name into v_room_name from pms_rooms where id = p_room;
        raise exception '% is already taken on %', v_room_name, v_night;
      end;
    end if;
  end loop;

  -- One checked-in guest per room.
  if v_res.status = 'checked_in' and p_room is not null and exists (
    select 1 from pms_reservation_rooms rr join pms_reservations r on r.id = rr.reservation_id
     where rr.room_id = p_room and r.status = 'checked_in' and r.id <> p_res) then
    raise exception 'That room still has a checked-in guest';
  end if;

  -- New room lines on the bill.
  update pms_folio_lines set voided = true where reservation_id = p_res and kind = 'room' and not voided;
  for v_night in select generate_series(v_in, v_out - 1, interval '1 day')::date loop
    v_i := v_i + 1;
    if v_i < v_nights then v_line := round(v_net / v_nights, 2);
    else v_line := v_net - round(v_net / v_nights, 2) * (v_nights - 1); end if;
    insert into pms_folio_lines (tenant_id, reservation_id, kind, description, amount, night, created_by)
    values (p_tenant, p_res, 'room', v_type_name || ' · ' || to_char(v_night, 'DD Mon YYYY') || ' · ' || coalesce(v_plan.name, 'Rate'), v_line, v_night, p_by);
  end loop;

  update pms_reservation_rooms set room_type_id = p_type, room_id = p_room, price_total = v_net where id = v_rr.id;
  update pms_reservations set check_in = v_in, check_out = v_out, updated_at = now(),
         total = (select coalesce(sum(amount), 0) from pms_folio_lines where reservation_id = p_res and kind = 'room' and not voided)
   where id = p_res returning total into v_total;

  select name into v_room_name from pms_rooms where id = p_room;
  insert into pms_reservation_events (tenant_id, reservation_id, event_type, detail, by_whom)
  values (p_tenant, p_res, 'moved',
    format('to %s%s, %s → %s, price %s (%s)', v_type_name, coalesce(' · ' || v_room_name, ' · unassigned'),
      to_char(v_in, 'DD Mon'), to_char(v_out, 'DD Mon'), v_net, p_mode), p_by);

  return jsonb_build_object('total', v_total, 'net', v_net);
end $$;

revoke all on function public.pms_move_reservation(uuid, uuid, uuid, uuid, date, text, numeric, text) from public, anon, authenticated;
