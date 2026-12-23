-- Less waste: short email previews for lists, a shared weather cache, live updates for the bar POS and payments.
alter table public.inbound_emails add column if not exists body_preview text generated always as (left(body_text, 300)) stored;
alter table public.outbound_emails add column if not exists body_preview text generated always as (left(body_text, 300)) stored;
create table if not exists public.weather_cache (key text primary key, data jsonb not null, fetched_at timestamptz not null default now());
alter table public.weather_cache enable row level security;
do $$
declare t text;
begin
  foreach t in array array['pos_tabs','pos_items','payment_requests','payment_events'] loop
    if to_regclass('public.'||t) is not null and not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and tablename=t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;
