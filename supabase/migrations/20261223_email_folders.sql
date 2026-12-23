-- Email: Inbox / Spam / Trash for incoming mail, Sent / Trash for mail sent from the panel.
alter table public.inbound_emails
  add column if not exists folder text not null default 'inbox',
  add column if not exists trashed_at timestamptz;
alter table public.inbound_emails drop constraint if exists inbound_emails_folder_check;
alter table public.inbound_emails add constraint inbound_emails_folder_check check (folder in ('inbox','spam','trash'));
create index if not exists inbound_emails_tenant_folder on public.inbound_emails (tenant_id, folder, received_at desc);
create index if not exists inbound_emails_tenant_from on public.inbound_emails (tenant_id, from_email);
alter table public.outbound_emails
  add column if not exists folder text not null default 'sent',
  add column if not exists trashed_at timestamptz;
alter table public.outbound_emails drop constraint if exists outbound_emails_folder_check;
alter table public.outbound_emails add constraint outbound_emails_folder_check check (folder in ('sent','trash'));
