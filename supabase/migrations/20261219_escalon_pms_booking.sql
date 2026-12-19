-- Omega PMS (branch escalon-pms): booking / cancel / room-assignment functions.
-- Applied to the escalon-pms database (eterwxranidksligpioc) 2026-12-19.
-- Each runs as ONE transaction with a per-room-type lock, so two bookings at the
-- same moment can never take the same unit (pms_room_nights primary key is the
-- final guard). Called only by server code with the service key (never from browsers).

create or replace function public.pms_create_reservation(p_tenant uuid, p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_type uuid := (p->>'room_type_id')::uuid;
  v_in date := (p->>'check_in')::date;
  v_out date := (p->>'check_out')::date;
  v_room uuid := nullif(p->>'room_id', '')::uuid;
  v_kind text := coalesce(nullif(p->>'rate_plan', ''), 'standard');
  v_source text := coalesce(nullif(p->>'source', ''), 'direct');
  v_override numeric := nullif(p->>'total', '')::numeric;
  v_nights int;
  v_units int;
  v_plan record;
  v_disc numeric := 0;
  v_night date;
  v_price numeric;
  v_sum numeric := 0;
  v_slot int;
  v_res uuid;
  v_rr uuid;
  v_code text;
  v_type_name text;
  v_total numeric;
  v_line numeric;
  v_i int := 0;
begin
  if v_in is null or v_out is null or v_out <= v_in then
    raise exception 'Check-out must be after check-in';
  end if;
  v_nights := v_out - v_in;
  select name into v_type_name from pms_room_types where id = v_type and tenant_id = p_tenant;
  if v_type_name is null then raise exception 'Unknown room type'; end if;
  if v_room is not null and not exists (select 1 from pms_rooms where id = v_room and tenant_id = p_tenant and room_type_id = v_type and active) then
    raise exception 'That room does not belong to room type %', v_type_name;
  end if;

  perform pg_advisory_xact_lock(hashtext('pms:' || v_type::text));

  select count(*) into v_units from pms_rooms where tenant_id = p_tenant and room_type_id = v_type and active;
  if v_units = 0 then raise exception 'Room type % has no active rooms', v_type_name; end if;

  select * into v_plan from pms_rate_plans where tenant_id = p_tenant and kind = v_kind and active;
  if not found then raise exception 'Unknown rate plan %', v_kind; end if;
  if v_nights < v_plan.min_nights then
    raise exception '% rate needs at least % nights', v_plan.name, v_plan.min_nights;
  end if;
  v_disc := v_plan.discount_pct;

  -- Nightly prices (before tax). A missing price is only allowed when a total (before tax) is given.
  for v_night in select generate_series(v_in, v_out - 1, interval '1 day')::date loop
    select price into v_price from pms_rates where room_type_id = v_type and night = v_night;
    if v_price is null and v_override is null then
      raise exception 'No price set for % on %', v_type_name, v_night;
    end if;
    v_sum := v_sum + coalesce(v_price, 0);
  end loop;
  v_total := coalesce(v_override, round(v_sum * (1 - v_disc / 100), 2));

  loop
    v_code := upper(substr(md5(gen_random_uuid()::text), 1, 6));
    exit when not exists (select 1 from pms_reservations where tenant_id = p_tenant and code = v_code);
  end loop;

  insert into pms_reservations (tenant_id, code, source, channel_booking_id, rate_plan_id, check_in, check_out,
    adults, children, guest_name, guest_email, guest_phone, guest_country, estimated_arrival, notes, total,
    ota_collects, created_by)
  values (p_tenant, v_code, v_source, nullif(p->>'channel_booking_id', ''), v_plan.id, v_in, v_out,
    coalesce((p->>'adults')::int, 1), coalesce((p->>'children')::int, 0),
    coalesce(nullif(trim(p->>'guest_name'), ''), 'Guest'), nullif(trim(p->>'guest_email'), ''),
    nullif(trim(p->>'guest_phone'), ''), nullif(trim(p->>'guest_country'), ''),
    nullif(p->>'estimated_arrival', '')::time, nullif(p->>'notes', ''), v_total,
    v_source in ('booking_com', 'airbnb', 'expedia'), nullif(p->>'created_by', ''))
  returning id into v_res;

  insert into pms_reservation_rooms (tenant_id, reservation_id, room_type_id, room_id, price_total)
  values (p_tenant, v_res, v_type, v_room, v_total) returning id into v_rr;

  for v_night in select generate_series(v_in, v_out - 1, interval '1 day')::date loop
    select min(s) into v_slot from generate_series(1, v_units) s
     where not exists (select 1 from pms_room_nights n where n.room_type_id = v_type and n.night = v_night and n.slot_no = s);
    if v_slot is null then
      raise exception 'No % room free on %', v_type_name, v_night;
    end if;
    insert into pms_room_nights (tenant_id, room_type_id, night, slot_no, reservation_room_id)
    values (p_tenant, v_type, v_night, v_slot, v_rr);
    if v_room is not null then
      begin
        insert into pms_room_assignments (tenant_id, room_id, night, reservation_room_id) values (p_tenant, v_room, v_night, v_rr);
      exception when unique_violation then
        raise exception 'That room is already taken on %', v_night;
      end;
    end if;

    -- Guest bill: one line per night; the stay total is spread evenly so it always adds up exactly.
    v_i := v_i + 1;
    if v_i < v_nights then
      v_line := round(v_total / v_nights, 2);
    else
      v_line := v_total - round(v_total / v_nights, 2) * (v_nights - 1);
    end if;
    insert into pms_folio_lines (tenant_id, reservation_id, kind, description, amount, night, created_by)
    values (p_tenant, v_res, 'room', v_type_name || ' · ' || to_char(v_night, 'DD Mon YYYY') || ' · ' || v_plan.name, v_line, v_night, 'system');
  end loop;

  -- Rates are BEFORE tax: the folio trigger (pms_folio_tax) adds IVA + ISH to each night, so the
  -- reservation total is what the guest pays = the sum of the taxed room lines.
  -- No room chosen: take the first room of the type that is free for the whole stay (Oliver 2026-12-19).
  if v_room is null then
    perform pms_auto_assign_room(p_tenant, v_rr, coalesce(nullif(p->>'created_by', ''), 'system'));
  end if;
  update pms_reservations set total = (select coalesce(sum(amount), 0) from pms_folio_lines where reservation_id = v_res and kind = 'room')
   where id = v_res returning total into v_total;

  insert into pms_reservation_events (tenant_id, reservation_id, event_type, detail, by_whom)
  values (p_tenant, v_res, 'created', v_source || ' · ' || v_plan.name, nullif(p->>'created_by', ''));

  return jsonb_build_object('id', v_res, 'code', v_code, 'total', v_total);
end $$;

create or replace function public.pms_cancel_reservation(p_tenant uuid, p_res uuid, p_by text)
returns void language plpgsql security definer set search_path = public as $$
declare v_status text;
begin
  select status into v_status from pms_reservations where id = p_res and tenant_id = p_tenant for update;
  if v_status is null then raise exception 'Reservation not found'; end if;
  if v_status = 'cancelled' then raise exception 'Reservation is already cancelled'; end if;
  -- Any other status can be cancelled, also after the stay (Oliver 2026-12-19): nights released, room charges voided.
  delete from pms_room_nights where reservation_room_id in (select id from pms_reservation_rooms where reservation_id = p_res);
  delete from pms_room_assignments where reservation_room_id in (select id from pms_reservation_rooms where reservation_id = p_res);
  update pms_folio_lines set voided = true where reservation_id = p_res and kind = 'room';
  update pms_reservations set status = 'cancelled', cancelled_at = now(), updated_at = now() where id = p_res;
  insert into pms_reservation_events (tenant_id, reservation_id, event_type, detail, by_whom)
  values (p_tenant, p_res, 'cancelled', case when v_status <> 'confirmed' then 'was ' || replace(v_status, '_', ' ') end, p_by);
end $$;

-- Puts a booked room on a physical room (or clears it with p_room null) for all its nights.
create or replace function public.pms_assign_room(p_tenant uuid, p_rr uuid, p_room uuid, p_by text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_rr record;
  v_res record;
  v_night date;
  v_name text;
begin
  select * into v_rr from pms_reservation_rooms where id = p_rr and tenant_id = p_tenant for update;
  if not found then raise exception 'Booked room not found'; end if;
  select * into v_res from pms_reservations where id = v_rr.reservation_id;
  if v_res.status in ('cancelled', 'checked_out') then raise exception 'Reservation is %', replace(v_res.status, '_', ' '); end if;
  if p_room is not null and not exists (select 1 from pms_rooms where id = p_room and tenant_id = p_tenant and room_type_id = v_rr.room_type_id and active) then
    raise exception 'Pick a room of the booked room type';
  end if;
  delete from pms_room_assignments where reservation_room_id = p_rr;
  if p_room is not null then
    for v_night in select generate_series(v_res.check_in, v_res.check_out - 1, interval '1 day')::date loop
      begin
        insert into pms_room_assignments (tenant_id, room_id, night, reservation_room_id) values (p_tenant, p_room, v_night, p_rr);
      exception when unique_violation then
        select name into v_name from pms_rooms where id = p_room;
        raise exception '% is already taken on %', v_name, v_night;
      end;
    end loop;
  end if;
  update pms_reservation_rooms set room_id = p_room where id = p_rr;
  select name into v_name from pms_rooms where id = p_room;
  insert into pms_reservation_events (tenant_id, reservation_id, event_type, detail, by_whom)
  values (p_tenant, v_res.id, 'room_assigned', coalesce(v_name, 'unassigned'), p_by);
end $$;

revoke all on function public.pms_create_reservation(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.pms_cancel_reservation(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.pms_assign_room(uuid, uuid, uuid, text) from public, anon, authenticated;

-- Automatic room assignment (applied as migration pms_auto_assign_room): first room of the type, in room order,
-- free on every night of the stay. Null when no single room is free for the whole stay (staff assign by hand).
create or replace function public.pms_auto_assign_room(p_tenant uuid, p_rr uuid, p_by text default 'system')
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_type uuid; v_res uuid; v_in date; v_out date; v_room uuid; v_room_name text; v_status text;
begin
  select rr.room_type_id, rr.reservation_id, r.check_in, r.check_out, r.status
    into v_type, v_res, v_in, v_out, v_status
    from pms_reservation_rooms rr join pms_reservations r on r.id = rr.reservation_id
   where rr.id = p_rr and rr.tenant_id = p_tenant and rr.room_id is null;
  if v_type is null or v_status in ('cancelled', 'no_show') then return null; end if;
  perform pg_advisory_xact_lock(hashtext('pms:' || v_type::text));
  select ro.id, ro.name into v_room, v_room_name
    from pms_rooms ro
   where ro.tenant_id = p_tenant and ro.room_type_id = v_type and ro.active
     and not exists (select 1 from pms_room_assignments a where a.room_id = ro.id and a.night >= v_in and a.night < v_out)
   order by ro.sort_order, ro.name
   limit 1;
  if v_room is null then return null; end if;
  begin
    insert into pms_room_assignments (tenant_id, room_id, night, reservation_room_id)
    select p_tenant, v_room, d::date, p_rr from generate_series(v_in, v_out - 1, interval '1 day') d;
  exception when unique_violation then
    return null;
  end;
  update pms_reservation_rooms set room_id = v_room where id = p_rr;
  insert into pms_reservation_events (tenant_id, reservation_id, event_type, detail, by_whom)
  values (p_tenant, v_res, 'room_assigned', v_room_name || ' (assigned automatically)', p_by);
  return v_room;
end $$;
revoke all on function public.pms_auto_assign_room(uuid, uuid, text) from public, anon, authenticated;

-- Folio external_ref: plain unique index (see 20261219_escalon_pms_stripe.sql), applied as pms_folio_external_ref_full_unique.
