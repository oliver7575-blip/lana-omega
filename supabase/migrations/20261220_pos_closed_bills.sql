-- POS closed bills: what was paid, how, refunds per line, and reopening a bill onto its table.
alter table pos_tabs
  add column if not exists pay_intent text,
  add column if not exists paid_method text,
  add column if not exists paid_amount numeric,
  add column if not exists refunded_amount numeric not null default 0,
  add column if not exists refunded_lines int[] not null default '{}',
  add column if not exists refunds jsonb not null default '[]',
  add column if not exists reopened_at timestamptz,
  add column if not exists closed_by text;

alter table pos_tabs drop constraint if exists pos_tabs_status_check;
alter table pos_tabs add constraint pos_tabs_status_check
  check (status in ('open','paid','void','moved','charged','awaiting_payment','reopened'));

-- Bills paid before this change: work out the method, amount and Stripe payment from the note.
update pos_tabs set
  paid_method = case when note ilike '%phone (Stripe%' then 'stripe' else 'cash' end,
  pay_intent = coalesce(pay_intent, substring(note from '(pi_[A-Za-z0-9]+)')),
  paid_amount = coalesce(paid_amount, pay_amount,
    (select coalesce(sum((i->>'price')::numeric * (i->>'quantity')::numeric), 0) from jsonb_array_elements(items) i))
where status = 'paid' and paid_method is null;

create index if not exists pos_tabs_closed on pos_tabs (tenant_id, status, closed_at desc);
