-- Email: Inbox / Spam / Trash for incoming mail; Outbox (sent from the panel) and Trash for outgoing mail.
create table if not exists public.outbound_emails (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  to_email text not null,
  cc text,
  subject text not null,
  body_text text not null,
  reply_to_email_id uuid references public.inbound_emails(id) on delete set null,
  sent_by text,
  status text not null default 'sent' check (status in ('sent','failed')),
  error text,
  sent_at timestamptz not null default now(),
  folder text not null default 'sent' check (folder in ('sent','trash')),
  trashed_at timestamptz
);
create index if not exists outbound_emails_tenant on public.outbound_emails (tenant_id, sent_at desc);
alter table public.outbound_emails enable row level security;
drop policy if exists outbound_emails_tenant on public.outbound_emails;
create policy outbound_emails_tenant on public.outbound_emails for select using (tenant_id = current_tenant_id());

alter table public.inbound_emails
  add column if not exists folder text not null default 'inbox',
  add column if not exists trashed_at timestamptz;
alter table public.inbound_emails drop constraint if exists inbound_emails_folder_check;
alter table public.inbound_emails add constraint inbound_emails_folder_check check (folder in ('inbox','spam','trash'));
create index if not exists inbound_emails_tenant_folder on public.inbound_emails (tenant_id, folder, received_at desc);
create index if not exists inbound_emails_tenant_from on public.inbound_emails (tenant_id, from_email);
