-- Printable (non-fiscal) invoices per reservation: numbered per hotel, contents frozen when issued. APPLIED to escalon-pms.
create table if not exists pms_invoices (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  reservation_id uuid not null references pms_reservations(id) on delete cascade,
  number int not null,
  issued_at timestamptz not null default now(),
  language text not null default 'es' check (language in ('es', 'en')),
  issuer jsonb not null default '{}',
  bill_to jsonb not null default '{}',
  lines jsonb not null default '[]',
  totals jsonb not null default '{}',
  status text not null default 'issued' check (status in ('issued', 'void')),
  created_by text,
  voided_at timestamptz,
  unique (tenant_id, number)
);
create index if not exists pms_invoices_res on pms_invoices (reservation_id);
alter table pms_invoices enable row level security;
drop policy if exists pms_invoices_tenant on pms_invoices;
create policy pms_invoices_tenant on pms_invoices for all using (tenant_id = current_tenant_id()) with check (tenant_id = current_tenant_id());

create or replace function public.pms_next_invoice_number(p_tenant uuid) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform pg_advisory_xact_lock(hashtext('pms_invoice:' || p_tenant::text));
  select coalesce(max(number), 0) + 1 into n from pms_invoices where tenant_id = p_tenant;
  return n;
end $$;
revoke all on function public.pms_next_invoice_number(uuid) from public, anon, authenticated;
