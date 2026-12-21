-- email_templates purpose 'payment_link' + a default bilingual template for Escalón. APPLIED to escalon-pms.
alter table public.email_templates drop constraint if exists email_templates_purpose_check;
alter table public.email_templates add constraint email_templates_purpose_check
  check (purpose = any (array['new_reservation','arrival_reminder','arrival_time_reminder','post_stay','room_ready','payment_link']));
