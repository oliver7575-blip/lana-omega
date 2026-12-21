-- Reopened bills that were paid by phone (Stripe), card terminal or transfer keep their payment:
-- the amount travels with the table's open tab as "already paid" (credit) until the tab is settled.
alter table pos_tabs
  add column if not exists credit numeric not null default 0,
  add column if not exists credit_method text,
  add column if not exists credit_from uuid;
