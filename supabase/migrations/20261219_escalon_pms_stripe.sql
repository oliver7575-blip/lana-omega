-- Omega PMS (branch escalon-pms): Stripe payments. Applied to the escalon-pms database 2026-12-19.
-- external_ref = Stripe Checkout Session id (payments) or Refund id (refunds): one bill line per Stripe event.
alter table public.pms_folio_lines
  add column if not exists external_ref text,
  add column if not exists stripe_payment_intent text;
-- Plain (not partial) unique index: upsert onConflict(tenant_id, external_ref) only matches a plain one. NULLs stay distinct.
create unique index if not exists pms_folio_lines_external_ref on public.pms_folio_lines (tenant_id, external_ref);
alter table public.tenant_integrations drop constraint if exists tenant_integrations_integration_type_check;
alter table public.tenant_integrations add constraint tenant_integrations_integration_type_check
  check (integration_type = any (array['whatsapp','instagram','email','pms_cloudbeds','pms_lodgify',
    'transcription_deepgram','costs_anthropic','pms_omega','channel_channex','payments_stripe']));
