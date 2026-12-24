-- Escalón: reservation numbers are 10 random digits (never starting with 0), unique per hotel.
create or replace function public.pms_new_reservation_code(p_tenant uuid) returns text
language plpgsql volatile set search_path = public as $$
declare v text;
begin
  loop
    v := (1 + floor(random() * 9))::int::text || lpad(floor(random() * 1000000000)::bigint::text, 9, '0');
    exit when not exists (select 1 from pms_reservations where tenant_id = p_tenant and code = v);
  end loop;
  return v;
end $$;
revoke all on function public.pms_new_reservation_code(uuid) from public, anon, authenticated;
grant execute on function public.pms_new_reservation_code(uuid) to service_role;

-- pms_create_reservation now calls it in place of upper(substr(md5(gen_random_uuid()::text), 1, 6)).
do $$
declare d text;
begin
  select pg_get_functiondef(p.oid) into d from pg_proc p join pg_namespace s on s.oid = p.pronamespace
   where s.nspname = 'public' and p.proname = 'pms_create_reservation' limit 1;
  if position('upper(substr(md5(gen_random_uuid()::text), 1, 6))' in d) > 0 then
    execute replace(d, 'upper(substr(md5(gen_random_uuid()::text), 1, 6))', 'public.pms_new_reservation_code(p_tenant)');
  end if;
end $$;
