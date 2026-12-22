export const INTEGRATION_TYPES = [
  'whatsapp',
  'instagram',
  'email',
  'pms_cloudbeds',
  'pms_lodgify',
  'transcription_deepgram',
  'costs_anthropic',
  'channel_channex',
  'payments_stripe',
  'invoicing_senhub',
] as const
export type IntegrationType = (typeof INTEGRATION_TYPES)[number]

export interface IntegrationFieldDef {
  key: string
  label: string
  type: 'text' | 'password'
}

export type IntegrationGroup = 'messaging' | 'pms' | 'payments' | 'tools'

export interface IntegrationDef {
  type: IntegrationType
  label: string
  /** Section on the Integrations page. */
  group?: IntegrationGroup
  /** One line on what it does. */
  description?: string
  /** Only for hotels on this PMS ('external' = Cloudbeds/Lodgify hotels, 'omega' = Omega's own PMS). */
  onlyFor?: 'external' | 'omega'
  // Secret fields — encrypted before storage, never queryable in SQL.
  credentialFields: IntegrationFieldDef[]
  // Non-secret identifiers — stored in plain jsonb `config`, so they CAN be
  // queried directly (e.g. the inbound WhatsApp webhook looks up which
  // tenant owns a given phone_number_id by querying this field).
  configFields: IntegrationFieldDef[]
}

export const INTEGRATIONS: IntegrationDef[] = [
  {
    type: 'whatsapp',
    label: 'WhatsApp Business',
    group: 'messaging',
    description: 'Guest and staff WhatsApp messages: Lana replies, staff reminders and notifications.',
    credentialFields: [
      { key: 'access_token', label: 'Access Token', type: 'password' },
      { key: 'app_secret', label: 'App secret of the Meta app that sends this number\'s webhooks', type: 'password' },
      { key: 'relay_secret', label: 'Relay secret (only if messages are forwarded by Make — coexistence numbers)', type: 'password' },
    ],
    configFields: [
      { key: 'phone_number_id', label: 'Phone Number ID', type: 'text' },
      { key: 'waba_id', label: 'WhatsApp Business Account ID', type: 'text' },
    ],
  },
  {
    // Instagram Direct. Works with an Instagram Login token (leave Page ID
    // blank) or a Facebook Page token (fill in the Page ID).
    type: 'instagram',
    label: 'Instagram',
    group: 'messaging',
    description: 'Lana answers Instagram direct messages.',
    credentialFields: [
      { key: 'access_token', label: 'Access token', type: 'password' },
      { key: 'app_secret', label: 'App secret of the Meta app sending the webhooks (optional if it is the same app as WhatsApp)', type: 'password' },
    ],
    configFields: [
      { key: 'account_id', label: 'Instagram account ID (professional account)', type: 'text' },
      { key: 'page_id', label: 'Facebook Page ID (only if connected through a Facebook Page)', type: 'text' },
    ],
  },
  {
    type: 'email',
    label: 'Email (SMTP)',
    group: 'messaging',
    description: 'Sends and reads the hotel\'s email (guest emails, confirmations).',
    credentialFields: [{ key: 'smtp_password', label: 'SMTP Password', type: 'password' }],
    configFields: [
      { key: 'smtp_host', label: 'SMTP Host', type: 'text' },
      { key: 'smtp_port', label: 'SMTP Port', type: 'text' },
      { key: 'smtp_user', label: 'SMTP Username', type: 'text' },
      { key: 'from_name', label: 'Sender name shown to guests (e.g. Hotel Escalón)', type: 'text' },
      { key: 'imap_host', label: 'IMAP Host for reading incoming email (optional — defaults to the SMTP host with imap. instead of smtp.)', type: 'text' },
    ],
  },
  {
    type: 'pms_cloudbeds',
    label: 'Cloudbeds (PMS)',
    group: 'pms',
    description: 'Reservations, rooms and guest bills from Cloudbeds.',
    onlyFor: 'external',
    credentialFields: [{ key: 'api_key', label: 'API Key', type: 'password' }],
    configFields: [{ key: 'property_id', label: 'Property ID', type: 'text' }],
  },
  {
    // Vacation-rental PMS. One API key per Lodgify account (Settings → Public
    // API; needs a plan with API access). Property ID is only needed when the
    // account holds more than one property.
    type: 'pms_lodgify',
    label: 'Lodgify (PMS)',
    group: 'pms',
    description: 'Reservations and properties from Lodgify.',
    onlyFor: 'external',
    credentialFields: [{ key: 'api_key', label: 'API Key (Lodgify → Settings → Public API)', type: 'password' }],
    configFields: [{ key: 'property_id', label: 'Property ID (only if the Lodgify account has several properties)', type: 'text' }],
  },
  {
    // Lets the concierge understand guests' WhatsApp voice notes. Without it,
    // Lana politely asks guests to type instead.
    type: 'transcription_deepgram',
    label: 'Voice notes (Deepgram)',
    group: 'tools',
    description: 'Turns guest and staff voice notes into text so Lana can read them.',
    credentialFields: [{ key: 'api_key', label: 'Deepgram API Key', type: 'password' }],
    configFields: [],
  },
  {
    // Channel manager for hotels on Omega's own PMS: connects Booking.com, Airbnb,
    // Expedia… Key from Channex → Profile → API keys. Staging until certified.
    type: 'channel_channex',
    label: 'Channex (channel manager)',
    group: 'pms',
    description: 'Sends rates and availability to Booking.com, Airbnb and Expedia and brings their bookings and chats in.',
    credentialFields: [{ key: 'api_key', label: 'Channex API key', type: 'password' }],
    configFields: [
      { key: 'environment', label: 'Environment: staging or production (blank = staging)', type: 'text' },
      { key: 'property_id', label: 'Channex property ID (leave blank — Omega creates it)', type: 'text' },
    ],
  },
  {
    // Card payments for hotels on Omega's own PMS (payment links, deposits, refunds).
    // Secret key from Stripe → Developers → API keys (sk_test_… while testing).
    // Signing secret from the webhook endpoint …/api/webhooks/stripe/<hotel id> (whsec_…).
    type: 'payments_stripe',
    label: 'Payments (Stripe)',
    group: 'payments',
    description: 'Deposits and payments on the booking page and payment links in chats, plus refunds.',
    credentialFields: [
      { key: 'secret_key', label: 'Secret key (sk_test_… or sk_live_…)', type: 'password' },
      { key: 'webhook_secret', label: 'Webhook signing secret (whsec_…) — optional, payments are also checked every few minutes', type: 'password' },
    ],
    configFields: [],
  },
  {
    // CFDI 4.0 (facturas) through SenHub, pay per timbre. Key: SenHub panel → API Keys (sk_test_… / sk_live_…).
    // The CSD / e.FIRMA is uploaded in SenHub's own panel, never here.
    type: 'invoicing_senhub',
    label: 'Facturación CFDI (SenHub)',
    group: 'payments',
    description: 'Facturas for guests (they request them with the link on their receipt) and the monthly factura global.',
    credentialFields: [{ key: 'api_key', label: 'SenHub API key (sk_test_… or sk_live_…)', type: 'password' }],
    configFields: [
      { key: 'emisor_rfc', label: 'RFC emisor', type: 'text' },
      { key: 'emisor_nombre', label: 'Nombre / razón social (exactly as on the Constancia)', type: 'text' },
      { key: 'emisor_regimen', label: 'Régimen fiscal (code, e.g. 612 or 626)', type: 'text' },
      { key: 'lugar_expedicion', label: 'Código postal de expedición', type: 'text' },
      { key: 'ish_mode', label: 'ISH on the factura: leave empty = local-taxes complement (normal); type linea = as its own line', type: 'text' },
    ],
  },
  {
    // Powers the Claude figures on the Costs page. Needs an Admin key
    // (sk-ant-admin…) from Claude Console → Settings → Admin keys.
    type: 'costs_anthropic',
    label: 'Claude costs (Anthropic Admin key)',
    group: 'tools',
    description: 'Shows what Lana\'s AI costs on the Costs page.',
    credentialFields: [{ key: 'admin_key', label: 'Admin API key (sk-ant-admin…)', type: 'password' }],
    configFields: [{ key: 'workspace_id', label: 'Workspace ID (optional — leave blank for the whole account)', type: 'text' }],
  },
]
