-- Card kept on file at Stripe (guest consented on the payment page): references only, never card numbers. APPLIED to escalon-pms.
alter table pms_reservations
  add column if not exists stripe_customer text,
  add column if not exists stripe_payment_method text,
  add column if not exists card_brand text,
  add column if not exists card_last4 text,
  add column if not exists card_saved_at timestamptz;
