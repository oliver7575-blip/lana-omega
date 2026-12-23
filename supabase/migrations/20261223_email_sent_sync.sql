-- Sent mail in step with the mailbox: Message-ID on Outbox rows, and the poller's cursor for the Sent folder.
alter table public.outbound_emails add column if not exists message_id text;
create unique index if not exists outbound_emails_tenant_message on public.outbound_emails (tenant_id, message_id) where message_id is not null;
alter table public.email_poll_state add column if not exists sent_uid_validity bigint, add column if not exists sent_last_uid bigint;
