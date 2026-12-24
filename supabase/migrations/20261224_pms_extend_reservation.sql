-- Extend a stay: adds nights after check-out in the same room, one price (before tax) per new night.
create or replace function public.pms_extend_reservation(p_tenant uuid, p_res uuid, p_check_out date, p_nets numeric[], p_by text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_res record; v_rr record; v_plan record; v_type_name text; v_room_name text;
  v_units int; v_night date; v_slot int; v_i int := 0; v_n int; v_sum numeric := 0; v_total numeric;
begin
  select * into v_res from pms_reservations where id = p_res and tenant_id = p_tenant for update;
  if not found then raise exception 'Reservation not found'; end if;
  if v_res.status not in ('confirmed', 'checked_in') then raise exception 'Reservation is %', replace(v_res.status, '_', ' '); end if;
  if (select count(*) from pms_reservation_rooms where reservation_id = p_res) > 1 then
    raise exception 'Bookings with several rooms cannot be extended here yet';
  end if;
  select * into v_rr from pms_reservation_rooms where reservation_id = p_res limit 1;
  if p_check_out <= v_res.check_out then raise exception 'Pick a date after %', to_char(v_res.check_out, 'DD Mon'); end if;
  v_n := p_check_out - v_res.check_out;
  if coalesce(array_length(p_nets, 1), 0) <> v_n then raise exception 'One price per extra night, please'; end if;
  select name into v_type_name from pms_room_types where id = v_rr.room_type_id;
  select name into v_room_name from pms_rooms where id = v_rr.room_id;
  select * into v_plan from pms_rate_plans where id = v_res.rate_plan_id;
  perform pg_advisory_xact_lock(hashtext('pms:' || v_rr.room_type_id::text));
  select count(*) into v_units from pms_rooms where tenant_id = p_tenant and room_type_id = v_rr.room_type_id and active;
  for v_night in select generate_series(v_res.check_out, p_check_out - 1, interval '1 day')::date loop
    v_i := v_i + 1;
    if p_nets[v_i] is null or p_nets[v_i] < 0 then raise exception 'Enter a price for %', to_char(v_night, 'DD Mon'); end if;
    select min(s) into v_slot from generate_series(1, v_units) s
     where not exists (select 1 from pms_room_nights n where n.room_type_id = v_rr.room_type_id and n.night = v_night and n.slot_no = s);
    if v_slot is null then raise exception 'No % room free on %', v_type_name, to_char(v_night, 'DD Mon'); end if;
    insert into pms_room_nights (tenant_id, room_type_id, night, slot_no, reservation_room_id) values (p_tenant, v_rr.room_type_id, v_night, v_slot, v_rr.id);
    if v_rr.room_id is not null then
      begin
        insert into pms_room_assignments (tenant_id, room_id, night, reservation_room_id) values (p_tenant, v_rr.room_id, v_night, v_rr.id);
      exception when unique_violation then
        raise exception '% is already taken on %', v_room_name, to_char(v_night, 'DD Mon');
      end;
    end if;
    insert into pms_folio_lines (tenant_id, reservation_id, kind, description, amount, night, created_by)
    values (p_tenant, p_res, 'room', v_type_name || ' · ' || to_char(v_night, 'DD Mon YYYY') || ' · ' || coalesce(v_plan.name, 'Rate'), round(p_nets[v_i], 2), v_night, p_by);
    v_sum := v_sum + round(p_nets[v_i], 2);
  end loop;
  update pms_reservation_rooms set price_total = coalesce(price_total, 0) + v_sum where id = v_rr.id;
  update pms_reservations set check_out = p_check_out, updated_at = now(),
         total = (select coalesce(sum(amount), 0) from pms_folio_lines where reservation_id = p_res and kind = 'room' and not voided)
   where id = p_res returning total into v_total;
  insert into pms_reservation_events (tenant_id, reservation_id, event_type, detail, by_whom)
  values (p_tenant, p_res, 'extended', format('+%s night%s, check-out %s → %s, %s before tax', v_n, case when v_n = 1 then '' else 's' end,
    to_char(v_res.check_out, 'DD Mon'), to_char(p_check_out, 'DD Mon'), v_sum), p_by);
  return jsonb_build_object('total', v_total, 'nights', v_n);
end $$;
revoke all on function public.pms_extend_reservation(uuid, uuid, date, numeric[], text) from public, anon, authenticated;
grant execute on function public.pms_extend_reservation(uuid, uuid, date, numeric[], text) to service_role;
