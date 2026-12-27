-- Online check-ins are not escalations. A late-arrival alert keeps a hidden row only so that the team's WhatsApp reply
-- is matched to it, and never to another guest's escalation.
alter table public.escalations add column if not exists hidden boolean not null default false;
alter table public.guest_checkins add column if not exists alert_error text;
