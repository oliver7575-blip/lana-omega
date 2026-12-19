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
] as const
export type IntegrationType = (typeof INTEGRATION_TYPES)[number]

export interface IntegrationFieldDef {
  key: string
  label: string
  type: 'text' | 'password'
}

export interface IntegrationDef {
  type: IntegrationType
  label: string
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
    credentialFields: [{ key: 'smtp_password', label: 'SMTP Password', type: 'password' }],
    configFields: [
      { key: 'smtp_host', label: 'SMTP Host', type: 'text' },
      { key: 'smtp_port', label: 'SMTP Port', type: 'text' },
      { key: 'smtp_user', label: 'SMTP Username', type: 'text' },
      { key: 'imap_host', label: 'IMAP Host for reading incoming email (optional — defaults to the SMTP host with imap. instead of smtp.)', type: 'text' },
    ],
  },
  {
    type: 'pms_cloudbeds',
    label: 'Cloudbeds (PMS)',
    credentialFields: [{ key: 'api_key', label: 'API Key', type: 'password' }],
    configFields: [{ key: 'property_id', label: 'Property ID', type: 'text' }],
  },
  {
    // Vacation-rental PMS. One API key per Lodgify account (Settings → Public
    // API; needs a plan with API access). Property ID is only needed when the
    // account holds more than one property.
    type: 'pms_lodgify',
    label: 'Lodgify (PMS)',
    credentialFields: [{ key: 'api_key', label: 'API Key (Lodgify → Settings → Public API)', type: 'password' }],
    configFields: [{ key: 'property_id', label: 'Property ID (only if the Lodgify account has several properties)', type: 'text' }],
  },
  {
    // Lets the concierge understand guests' WhatsApp voice notes. Without it,
    // Lana politely asks guests to type instead.
    type: 'transcription_deepgram',
    label: 'Voice notes (Deepgram)',
    credentialFields: [{ key: 'api_key', label: 'Deepgram API Key', type: 'password' }],
    configFields: [],
  },
  {
    // Channel manager for hotels on Omega's own PMS: connects Booking.com, Airbnb,
    // Expedia… Key from Channex → Profile → API keys. Staging until certified.
    type: 'channel_channex',
    label: 'Channex (channel manager)',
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
    credentialFields: [
      { key: 'secret_key', label: 'Secret key (sk_test_… or sk_live_…)', type: 'password' },
      { key: 'webhook_secret', label: 'Webhook signing secret (whsec_…) — optional, payments are also checked every few minutes', type: 'password' },
    ],
    configFields: [],
  },
  {
    // Powers the Claude figures on the Costs page. Needs an Admin key
    // (sk-ant-admin…) from Claude Console → Settings → Admin keys.
    type: 'costs_anthropic',
    label: 'Claude costs (Anthropic Admin key)',
    credentialFields: [{ key: 'admin_key', label: 'Admin API key (sk-ant-admin…)', type: 'password' }],
    configFields: [{ key: 'workspace_id', label: 'Workspace ID (optional — leave blank for the whole account)', type: 'text' }],
  },
]
