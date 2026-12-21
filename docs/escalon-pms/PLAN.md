# Escalón — Omega's own PMS (with Channex)

Branch: `escalon-pms` (from `main`). Nothing here touches Soirée (Cloudbeds) or Lalo (Lodgify).

## Goal

Run Escalón (8 rooms) on a PMS built into Omega instead of Cloudbeds/Lodgify.
Booking.com, Airbnb, Expedia etc. are connected through **Channex** (white-label
channel manager API) — we never build OTA integrations ourselves.

Omega becomes the **source of truth** for rooms, rates, availability, bookings
and guest bills. Channex only relays prices/availability out and bookings in.

## How it plugs into Omega

- New PMS kind `omega` next to `cloudbeds` and `lodgify` in `lib/pms`.
  `lib/pms/omega.ts` implements `PmsAdapter` by reading Omega's own tables, so
  Lana (lookup, arrival time, availability, room photos), the crons and the
  new-reservation flow work unchanged.
- New integration type `channel_channex` (API key + Channex property id) on the
  Integrations page. Remember: `tenant_integrations_integration_type_check`
  needs a migration for every new type.
- Escalón gets its own tenant (hotel switcher), like Lalo.

## Data model (all tables tenant-scoped, RLS like everything else)

| Table | Purpose |
|---|---|
| `pms_room_types` | name, max guests, photos, Channex room type id |
| `pms_rooms` | physical rooms (8), room type, active, cleaning link |
| `pms_rate_plans` | e.g. "Standard", currency MXN, Channex rate plan id |
| `pms_rates` | per room type / rate plan / date: price, min stay, closed, CTA/CTD |
| `pms_reservations` | status (confirmed/cancelled/no_show/checked_in/checked_out), source (direct/walk_in/booking/airbnb/expedia/…), channel ids, dates, guest, totals, ETA |
| `pms_reservation_rooms` | one row per room per stay (multi-room bookings) |
| `pms_room_nights` | **one row per room per night** with a unique constraint — the database itself makes double-booking impossible |
| `pms_folios` / `pms_folio_lines` | guest bill: room nights, bar POS charges, payments, refunds; tax-included prices with IVA portion (same rule as the bar POS) |
| `pms_channex_events` | every inbound Channex webhook/booking revision stored raw, idempotent on revision id |
| `pms_ari_outbox` | queued availability/rate changes to push to Channex, retried until acknowledged |

## Phases

1. **Core PMS, no channels.** Tables above, `omega` adapter, panel pages:
   room types/rooms, rate calendar, reservations list + create/edit/cancel,
   Dashview/Calendar on Omega's own data, check-in/check-out (one checked-in
   reservation per room at a time, as for Soirée). Lana works for Escalón.
2. **Folios + bar POS.** Repoint the `escalon-pos` bar panel to post charges to
   `pms_folio_lines` instead of Cloudbeds. Record payments (cash/card/transfer).
3. **Channex on staging** (staging.channex.io is free). Property/room types/
   rate plans created via API, mapping iFrame embedded in Integrations,
   ARI push (outbox + full resync), booking revisions in via webhook → reservation
   → availability cut → ack. Outage recovery: periodic pull of unacked revisions.
4. **Channex certification** (their PMS certification tests, ~2–4 weeks).
5. **Direct booking + payments.** Booking page for Escalón, Stripe Checkout
   (deposit/full), Lana's availability tool books against Omega directly.
6. **Reports + CFDI.** Occupancy/revenue/night audit; CFDI via a PAC.
7. **Go live on Escalón.** Soirée stays on Cloudbeds until this has run cleanly.

## Rules carried over

- Room rates are BEFORE tax (IVA 16% + ISH 3% added). Bar POS prices are final, tax included. MXN.
- OTA bookings are paid via the platform — never request payment, ignore any
  balance (same as Soirée).
- Walk-ins never get a payment link.
- Cancelling an OTA booking in Omega does not cancel it on the OTA — show the notice.

## Decisions (Oliver, 2026-12-19)

- Channels at launch: **Booking.com, Airbnb, Expedia**.
- **4 room types** (8 rooms in total).
- Rate plans: **standard, non-refundable, weekly, monthly**. Standard holds the
  nightly prices; the other three are derived from it (discount %, and min
  7 / 28 nights for weekly / monthly) — Channex supports derived rate plans.
- Direct bookings: **free cancellation until 5 days before arrival; deposit = 1 night** at booking.
  Non-refundable = full prepayment, no refund.
- The bar POS (`escalon-pos`) is merged into this branch. Phase 2 repoints its
  room charges from Cloudbeds to Omega's own guest bill.

## Status

- [x] Branch created, POS merged
- [x] Phase 1 schema written: `supabase/migrations/20261219_escalon_pms.sql` (NOT applied yet)
- [x] Room types A, B, C, D (placeholder names), 2 rooms each (Rooms 1–8), 2 guests per room
- [x] Discounts: non-refundable -7.5%, weekly -12.5% (7+ nights), monthly -15% (28+ nights)
- [x] `lib/pms/omega.ts` adapter (Lana: lookup, phone match, arrival time, arrivals/departures,
      new bookings, availability with weekly/monthly discount, room photos) + `pms_omega` wired into `lib/pms`
- [x] Setup script `supabase/migrations/20261219_escalon_seed.sql` (`pms_seed_escalon(tenant)`)
- [x] Own database: Supabase project `escalon-pms` (ref `eterwxranidksligpioc`, us-east-1), fully separate
      from lana-omega. Omega's full schema copied (same 51 tables/columns/policies), PMS tables + setup applied.
      Old Beta project "Soiree" (riaccsqreuyhlrzgkoer) PAUSED 2026-12-19 to stay within the free plan
      (no writes since 2026-10-05).
- [x] Escalón hotel created: tenant `e0b8e2ec-bfb6-4e30-9880-1abb93ba61c6` (slug `escalon`), PMS = pms_omega.
- [x] Vercel Preview env vars for branch `escalon-pms` only: NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY.
- [ ] SUPABASE_SECRET_KEY for branch `escalon-pms` (Oliver: secret key can't be read via API)
- [ ] Oliver signs up on the preview, then link his login as Escalón owner
- [x] Booking functions in the DB (`20261219_escalon_pms_booking.sql`, applied to escalon-pms): pms_create_reservation
      (per-type lock, slot per night, room assignment, rate-plan discount + min nights, folio lines),
      pms_cancel_reservation, pms_assign_room. Tested (3rd booking on a full night refused, weekly 7×1000 = 6125, clash refused).
- [x] Panel: /pms calendar (rooms × 21 days, unassigned lanes, today's arrivals/departures/in house),
      /pms/reservations (views + search), /pms/reservations/new (live availability + price per rate plan),
      /pms/reservations/[id] (edit, assign room, check in/out with one-checked-in-per-room rule, no-show, cancel with
      OTA notice, guest bill with payments/charges/void, history), /pms/rates (28-day grid + bulk by period/weekday),
      /pms/rooms (rename types/rooms, guests, rate-plan discounts/policies). Sidebar shows PMS for pms_omega hotels;
      login/home open /pms for them.
- [x] Taxes (Oliver 2026-12-19): rates are BEFORE tax. Room nights + IVA 16% + ISH 3%, extras + IVA 16%
      (trigger pms_folio_tax adds them; folio amount = gross; reservation total = what the guest pays).
      Walk-in reservations: no taxes (Oliver).
- [x] Calendar drag & drop (Oliver 2026-12-19): drag a booking to another room / room type / day; dialog asks
      keep price, recalculate from the new type's rates (same rate plan) or enter a new price (before tax).
      DB function pms_move_reservation (20261219_escalon_pms_move.sql). Checked-in guests: room only, not dates.
- [x] Check back in (Oliver 2026-12-19): a guest checked out before the check-out date can be checked back in
      (same one-checked-in-per-room rule).
- [x] Minimum nights (Oliver 2026-12-19): editable per day and room type in the Rates calendar (and in bulk);
      enforced on new bookings and on moves (arrival day's minimum), and in Lana's availability. Lana quotes prices incl. taxes. Bar POS prices stay tax-included (separate rule).

## Guest chat via Channex Messages (Booking.com / Airbnb / Expedia)

Decided 2026-12-19: Escalón's OTA guests are handled by Lana inside the OTA's own chat (no phone
number needed — Airbnb hides/blocks them anyway). Code: `lib/channex-messages.ts`.

- **In:** Channex `message` webhook (`send_data: true`, same `x-omega-secret` header) →
  `/api/webhooks/channex/[tenantId]` → message filed in an `ota` conversation (one per Channex
  thread, table `pms_channex_threads`) → Lana answers in the same chat after an 8 s debounce,
  unless staff took over or the channel is off. Messages the team writes in the OTA extranet show
  as staff messages. Duplicates are ignored (`messages.external_id = 'cx:<id>'`).
- **Out:** `sendOtaMessage()` → `POST /message_threads/:id/messages` (or `/bookings/:id/messages`
  when no thread exists yet). Staff replies from the panel in an `ota` conversation go the same way.
- **Welcome:** a NEW booking revision from Channex → Lana writes a short welcome into that booking's
  chat (once per booking, `sent_reminders` 'new_reservation'). No phone numbers, links or payment talk.
- **Switches:** Integrations → Guest channels shows "Booking.com / Airbnb chat" and "Welcome in
  Booking.com / Airbnb chat" for hotels with Channex connected (`channel_settings.ota` / `.ota_welcome`).
- **Lana's rules in this chat:** plain text; never phone/WhatsApp/email/links or moving off-platform;
  never payments (OTA collects); booking already identified (no confirmation number asked).
- **DB:** `supabase/migrations/20261219_escalon_pms_channex_messages.sql` — APPLIED to escalon-pms
  2026-12-19. MUST also be applied to lana-omega before merging this branch (adds 'ota' to
  `conversations_channel_check`).

### To switch it on (Channex side)
- [ ] Install the **Messages** app on the Escalón property in Channex (Applications). Without it
      Channex answers 403 and nothing is sent.
- [ ] Re-run **Setup** on PMS → Channels: it now also creates the guest-chat webhook.
- [ ] Booking.com: messaging must be enabled for the connection; Airbnb: works once the listing is
      connected through Channex.
- [ ] Test on staging with Channex's Booking.com / Airbnb test accounts: guest message → Lana reply,
      panel reply, new test booking → welcome.

- [x] POS · Closed bills (/pos/closed): bills by date (today / yesterday / 7 / 30 days / custom), totals by method, refund a whole bill or one line (phone payments go back to the card via Stripe; cash / card terminal / transfer are recorded), reopen a bill onto its table (Stripe refunds first), room charges refundable from the same list. Migration 20261220_pos_closed_bills.sql.
- [x] POS · Property map: bar board drawn as Escalón from above (palapa, pool + deck, garden, Building A/B with rooms); tables and rooms dragged in Arrange (tables → pos_tables mx/my, rooms → channel_settings.pos_room_spots).
- [x] POS · Shape areas: map areas (palapa, deck, pool, garden, buildings, bar, lounge, sand) can be moved, resized at edges/corners, renamed, re-typed, added, deleted, brought to front, reset (channel_settings.pos_map_areas).
- [x] POS · Resize tables and rooms on the map (corner dot in Arrange; tables mw/mh, rooms w/h in pos_room_spots) + "Make all tables/rooms this size".
- [x] Look: Escalón uses the "Violeta Pill" design (canvas "Escalón PMS — look explorations"): brand "escalon" (shell), app/brand-escalon.css (concrete, violet, yellow accents, Fraunces), forced light theme, maroon logo, PMS calendar hooks (esc-*).
- [x] P2 Digital check-in: pms_checkins + private bucket checkin-ids (migration 20261221_pms_online_checkin.sql); guest page /checkin/<token> (EN/ES, details, optional ID photo, house rules + typed signature, pay balance); reservation panel (copy / WhatsApp / email link, status, details, 5-min photo link, house rules editor); daily cron /api/cron/online-checkin emails the link 2 days before arrival (production only).
- [x] POS · Reports (/pos/reports): any dates (presets + custom), filters (paid by, tables/rooms, category, table/room, staff, item, hours), KPIs (net, avg bill, IVA incl., refunds), by day / hour charts, payment / category / items / tables & rooms / staff / days tables, CSV and print.

### POS — reopening a paid bill (21 Dec)
- Cash: refunded automatically on reopen (recorded; staff hand the cash back). The table owes everything again.
- Phone (QR / link via Stripe), card terminal, transfer: NOT refunded. The payment rides on the table's open tab as
  "Paid earlier" (`pos_tabs.credit`, `credit_method`, `credit_from`), so the bill shows TO PAY = items − paid earlier.
  Pay by phone then charges only the balance (one Stripe line). Split / Slide to room are blocked while a credit exists.
- Closed bills shows a "Refund $X" button on a reopened non-cash bill while its payment is still on the open table;
  refunding (Stripe refund for phone payments) removes the credit so the table owes the full amount again.

### Block dates (21 Dec)
- `pms_blocks` + `pms_create_block()`: a block holds pms_room_nights / pms_room_assignments (block_id) like a booking,
  so the booking engine, staff form, Lana availability and Channex ARI all treat the room as taken.
- Calendar: "⛔ Block dates" button (dates, rooms per type, reason, note), "Block instead" while picking dates,
  grey striped bars; click a bar to remove the block. POST/DELETE /api/pms/blocks push ARI to Channex.

### Shifts & payroll (21 Dec)
- Side panel "Shifts & payroll" (Omega hotels): Schedule (week grid, repeat days, copy last week, ✓/✗ for past shifts),
  Payroll (week / quincena / month presets, hourly/daily/weekly pay, bonus/tips/advance/deduction, CSV, print),
  Employees (no login). Gross only — IMSS/ISR not calculated.

### Channex certification prep (21 Dec)
- Production needs Channex PMS certification (docs: pms-certification-tests). Oliver contacted Channex 21 Dec.
- ARI changes now queue (channex_ari_queue) and flush after ~3 s: one /availability call for bookings/blocks,
  one /restrictions call for price/restriction edits, only the changed nights and room types.
- Booking pulls push availability for the booked nights only (was ±31 days, both kinds).
- Already in place: property type + timezone, 500-day full sync, booking_revisions feed + ack, webhooks.
