-- CFDI via SenHub (escalon-pms): integration type invoicing_senhub + cfdi_requests. NOT YET APPLIED (approval timed out).
alter table public.tenant_integrations drop constraint if exists tenant_integrations_integration_type_check;
alter table public.tenant_integrations add constraint tenant_integrations_integration_type_check
  check (integration_type = any (array['whatsapp','instagram','email','pms_cloudbeds','pms_lodgify',
    'transcription_deepgram','costs_anthropic','pms_omega','channel_channex','payments_stripe','invoicing_senhub']));
create table if not exists cfdi_requests (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references tenants(id) on delete cascade,
  token text not null unique,
  source_kind text not null check (source_kind in ('pos_tab', 'reservation', 'global')),
  source_id text,
  label text,
  bill_date date not null,
  total numeric not null default 0,
  status text not null default 'open' check (status in ('open', 'stamped', 'in_global', 'cancelled', 'failed')),
  receptor jsonb, email text, uuid text, error text,
  global_id uuid references cfdi_requests(id),
  period text,
  sandbox boolean not null default true,
  created_at timestamptz not null default now(),
  stamped_at timestamptz,
  unique (tenant_id, source_kind, source_id)
);
create index if not exists cfdi_requests_month on cfdi_requests (tenant_id, bill_date);
alter table cfdi_requests enable row level security;
drop policy if exists cfdi_requests_tenant on cfdi_requests;
create policy cfdi_requests_tenant on cfdi_requests for select using (tenant_id = current_tenant_id());
