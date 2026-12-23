-- Email page updates the moment mail is saved; the mailbox is checked every 2 minutes (pg_cron job set separately).
do $$
declare t text;
begin
  foreach t in array array['inbound_emails','outbound_emails'] loop
    if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
