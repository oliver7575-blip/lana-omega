import { decryptCredentials, type EncryptedPayload } from './crypto'
import { waAddress } from './phone'

interface WhatsAppCredentials {
  access_token: string
}

/**
 * Converts the Markdown the AI naturally writes into WhatsApp's own
 * formatting, so guests don't see stray symbols.
 *   **bold** / __bold__  -> *bold*
 *   ## Heading           -> *Heading*
 *   [text](https://url)  -> text: https://url
 *   horizontal rules     -> removed
 * Single *x* and _x_ are already valid WhatsApp syntax and are left alone.
 */
export function toWhatsAppFormat(text: string): string {
  return text
    .replace(/\*\*(.+?)\*\*/g, '*$1*')
    .replace(/__(.+?)__/g, '*$1*')
    .replace(/^#{1,6}\s+(.+)$/gm, '*$1*')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) =>
      label.trim() === url.trim() ? url : `${label}: ${url}`
    )
    .replace(/^\s*(-{3,}|\*{3,}|_{3,})\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * Shows "typing…" to the guest (and marks their message as read) while Lana works on the reply.
 * WhatsApp keeps it up to ~25 s or until a message is sent. Best effort: never throws.
 */
export async function sendWhatsAppTyping(
  phoneNumberId: string,
  encryptedCredentials: EncryptedPayload,
  guestMessageId: string
): Promise<void> {
  try {
    const { access_token } = decryptCredentials<WhatsAppCredentials>(encryptedCredentials)
    const res = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${access_token}` },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        status: 'read',
        message_id: guestMessageId,
        typing_indicator: { type: 'text' },
      }),
      signal: AbortSignal.timeout(5000),
    })
    if (!res.ok) console.warn('[whatsapp] typing indicator rejected', res.status, (await res.text()).slice(0, 200))
  } catch (err) {
    console.warn('[whatsapp] typing indicator failed', err instanceof Error ? err.message : err)
  }
}

export async function sendWhatsAppMessage(
  phoneNumberId: string,
  encryptedCredentials: EncryptedPayload,
  to: string,
  text: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const { access_token } = decryptCredentials<WhatsAppCredentials>(encryptedCredentials)

    const response = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${access_token}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        ...waAddress(to),
        type: 'text',
        text: { body: toWhatsAppFormat(text) },
      }),
    })

    if (!response.ok) {
      const errText = await response.text()
      return { success: false, error: `WhatsApp send failed: ${response.status} ${errText}` }
    }

    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

// Native WhatsApp CTA button — used for send_contact_button. Uses Meta's
// "cta_url" interactive message type from general API knowledge, not
// verified against a real send yet — confirm with a real send now that
// WhatsApp inbound/outbound works end to end.
export async function sendWhatsAppInteractiveButton(
  phoneNumberId: string,
  encryptedCredentials: EncryptedPayload,
  to: string,
  bodyText: string,
  buttonUrl: string,
  buttonText: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const { access_token } = decryptCredentials<WhatsAppCredentials>(encryptedCredentials)

    const response = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${access_token}`,
      },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        ...waAddress(to),
        type: 'interactive',
        interactive: {
          type: 'cta_url',
          body: { text: toWhatsAppFormat(bodyText) },
          action: {
            name: 'cta_url',
            parameters: {
              display_text: buttonText,
              url: buttonUrl,
            },
          },
        },
      }),
    })

    if (!response.ok) {
      const errText = await response.text()
      return { success: false, error: `WhatsApp send failed: ${response.status} ${errText}` }
    }

    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

/**
 * Sends an image found at a URL. We download it ourselves and upload it to
 * WhatsApp first (like Beta does): sending a bare link makes Meta fetch it,
 * which many hosts (Cloudbeds included) block, and those failures are silent.
 */
export async function sendWhatsAppImage(
  phoneNumberId: string,
  encryptedCredentials: EncryptedPayload,
  to: string,
  imageUrl: string,
  caption?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const { access_token } = decryptCredentials<WhatsAppCredentials>(encryptedCredentials)

    const download = await fetch(imageUrl, { signal: AbortSignal.timeout(15000) })
    if (!download.ok) {
      return { success: false, error: `Photo download failed: ${download.status} ${imageUrl}` }
    }
    const bytes = await download.arrayBuffer()
    if (bytes.byteLength > 5 * 1024 * 1024) {
      return { success: false, error: `Photo is over WhatsApp's 5 MB limit: ${imageUrl}` }
    }
    let mime = (download.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase()
    if (mime !== 'image/jpeg' && mime !== 'image/png') {
      mime = /\.png(\?|$)/i.test(imageUrl) ? 'image/png' : 'image/jpeg'
    }

    const form = new FormData()
    form.append('messaging_product', 'whatsapp')
    form.append('type', mime)
    form.append('file', new Blob([bytes], { type: mime }), mime === 'image/png' ? 'photo.png' : 'photo.jpg')

    const upload = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access_token}` },
      body: form,
      signal: AbortSignal.timeout(20000),
    })
    if (!upload.ok) {
      return { success: false, error: `WhatsApp media upload failed: ${upload.status} ${await upload.text()}` }
    }
    const { id: mediaId } = (await upload.json()) as { id?: string }
    if (!mediaId) return { success: false, error: 'WhatsApp media upload returned no id' }

    const response = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        ...waAddress(to),
        type: 'image',
        image: { id: mediaId, ...(caption ? { caption } : {}) },
      }),
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) {
      return { success: false, error: `WhatsApp image send failed: ${response.status} ${await response.text()}` }
    }
    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

/**
 * A message with up to 3 reply buttons. Each button carries an id, so a tap
 * tells us exactly which item it belongs to. Only delivered inside the
 * 24-hour window (use an approved template otherwise).
 */
export async function sendWhatsAppButtons(
  phoneNumberId: string,
  encryptedCredentials: EncryptedPayload,
  to: string,
  body: string,
  buttons: { id: string; title: string }[]
): Promise<{ success: boolean; error?: string }> {
  try {
    const { access_token } = decryptCredentials<WhatsAppCredentials>(encryptedCredentials)
    const response = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messaging_product: 'whatsapp',
        ...waAddress(to),
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: body.slice(0, 1024) },
          action: {
            buttons: buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: b.id, title: b.title.slice(0, 20) } })),
          },
        },
      }),
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) {
      return { success: false, error: `WhatsApp buttons send failed: ${response.status} ${await response.text()}` }
    }
    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' }
  }
}

const FILE_TYPES: Record<string, 'image' | 'document'> = {
  'image/jpeg': 'image',
  'image/png': 'image',
  'application/pdf': 'document',
  'application/msword': 'document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'document',
  'application/vnd.ms-excel': 'document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'document',
  'application/vnd.ms-powerpoint': 'document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'document',
  'text/plain': 'document',
}

export const WHATSAPP_FILE_TYPES = Object.keys(FILE_TYPES)

/**
 * Sends a file the staff member attached: uploads it to WhatsApp, then sends it as a photo
 * (JPEG/PNG) or a document (PDF, Word, Excel, PowerPoint, text), with an optional caption.
 */
export async function sendWhatsAppFile(
  phoneNumberId: string,
  encryptedCredentials: EncryptedPayload,
  to: string,
  file: { bytes: ArrayBuffer; mime: string; filename: string },
  caption?: string
): Promise<{ success: boolean; error?: string }> {
  try {
    const kind = FILE_TYPES[file.mime]
    if (!kind) return { success: false, error: `WhatsApp can't send this kind of file (${file.mime || 'unknown'}). Use a JPEG/PNG photo, PDF, Word, Excel, PowerPoint or text file.` }
    if (kind === 'image' && file.bytes.byteLength > 5 * 1024 * 1024) return { success: false, error: "Photo is over WhatsApp's 5 MB limit" }
    const { access_token } = decryptCredentials<WhatsAppCredentials>(encryptedCredentials)

    const form = new FormData()
    form.append('messaging_product', 'whatsapp')
    form.append('type', file.mime)
    form.append('file', new Blob([file.bytes], { type: file.mime }), file.filename)
    const upload = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/media`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access_token}` },
      body: form,
      signal: AbortSignal.timeout(30000),
    })
    if (!upload.ok) return { success: false, error: `WhatsApp media upload failed: ${upload.status} ${await upload.text()}` }
    const { id: mediaId } = (await upload.json()) as { id?: string }
    if (!mediaId) return { success: false, error: 'WhatsApp media upload returned no id' }

    const cap = caption ? toWhatsAppFormat(caption) : undefined
    const payload = kind === 'image'
      ? { type: 'image', image: { id: mediaId, ...(cap ? { caption: cap } : {}) } }
      : { type: 'document', document: { id: mediaId, filename: file.filename, ...(cap ? { caption: cap } : {}) } }
    const response = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${access_token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...waAddress(to), ...payload }),
      signal: AbortSignal.timeout(15000),
    })
    if (!response.ok) return { success: false, error: `WhatsApp file send failed: ${response.status} ${await response.text()}` }
    return { success: true }
  } catch (err) {
    return { success: false, error: err instanceof Error ? err.message : 'Unknown error' }
  }
}
