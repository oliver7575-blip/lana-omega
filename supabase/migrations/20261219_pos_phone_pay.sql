-- Bar POS "Pay by phone" (QR → Stripe payment page). APPLIED to escalon-pms.
-- Items being paid sit in their own pos_tabs row with status 'awaiting_payment' until Stripe confirms.
alter table pos_tabs
  add column if not exists pay_session_id text,
  add column if not exists pay_url text,
  add column if not exists pay_amount numeric,
  add column if not exists pay_expires_at timestamptz;
alter table pos_tabs drop constraint if exists pos_tabs_status_check;
alter table pos_tabs add constraint pos_tabs_status_check check (status = any (array['open','paid','charged','moved','void','awaiting_payment']));
create index if not exists pos_tabs_pay_session on pos_tabs (pay_session_id) where pay_session_id is not null;
