-- Live updates in the panel: PMS tables send change events (Supabase Realtime; RLS still applies).
do $$
declare t text;
begin
  foreach t in array array['pms_reservations','pms_reservation_rooms','pms_blocks','pms_rates','pms_plan_rates','pms_folio_lines','pms_checkins','cfdi_requests','guest_profiles'] loop
    if to_regclass('public.'||t) is not null and not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
