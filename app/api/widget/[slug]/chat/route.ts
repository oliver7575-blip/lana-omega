import { makePaymentTool } from '@/lib/payments/lana-tool'
import { isLiveReservation } from '@/lib/reservation-link'
import { redactCardData } from '@/lib/card-redaction'
import { makeReviewTool } from '@/lib/reviews'
import { NextResponse } from 'next/server'
import { createServiceClient } from '@/lib/supabase/service'
import { generateReply } from '@/lib/anthropic'
import { pmsForTenant } from '@/lib/pms'
import { notifyStaff, dispatchEscalation } from '@/lib/escalation'
import { parseEscalationContacts, findEscalationContact } from '@/lib/escalation-contacts'
import { buildRoomPhotosTool } from '@/lib/room-photos'
import { buildBookingLinkInstruction } from '@/lib/booking-link'
import { AVAILABILITY_INSTRUCTION, buildAvailabilityTool } from '@/lib/availability-tool'
import { buildKnowledgeBaseSection } from '@/lib/knowledge-base'
import { buildLiveNotesSection } from '@/lib/live-notes'
import { RESERVATION_CHANGES, FUTURE_GUEST_ONLY_KB } from '@/lib/non-guest'

const RATE_LIMIT_WINDOW_MINUTES = 10
const RATE_LIMIT_MAX_MESSAGES = 15

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS })
}

export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const { searchParams } = new URL(request.url)
  const visitorId = searchParams.get('visitorId')

  if (!visitorId) {
    return NextResponse.json(
      { error: 'visitorId is required' },
      { status: 400, headers: CORS_HEADERS }
    )
  }

  const supabase = createServiceClient()

  const { data: tenant } = await supabase.from('tenants').select('id').eq('slug', slug).maybeSingle()
  if (!tenant) {
    return NextResponse.json({ error: 'Hotel not found' }, { status: 404, headers: CORS_HEADERS })
  }

  const syntheticPhone = `web:${visitorId}`

  const { data: guest } = await supabase
    .from('guests')
    .select('id')
    .eq('tenant_id', tenant.id)
    .eq('phone', syntheticPhone)
    .maybeSingle()

  if (!guest) {
    return NextResponse.json({ conversationId: null, messages: [] }, { headers: CORS_HEADERS })
  }

  const { data: conversation } = await supabase
    .from('conversations')
    .select('id')
    .eq('tenant_id', tenant.id)
    .eq('guest_id', guest.id)
    .eq('channel', 'widget')
    .neq('status', 'closed')
    .maybeSingle()

  if (!conversation) {
    return NextResponse.json({ conversationId: null, messages: [] }, { headers: CORS_HEADERS })
  }

  const { data: messages } = await supabase
    .from('messages')
    .select('sender_type, content, created_at')
    .eq('conversation_id', conversation.id)
    .order('created_at', { ascending: true })

  return NextResponse.json(
    { conversationId: conversation.id, messages: messages ?? [] },
    { headers: CORS_HEADERS }
  )
}

interface WidgetChatRequest {
  visitorId: string
  message: string
}

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params
  const body = (await request.json()) as Partial<WidgetChatRequest>
  const { visitorId } = body
  // Card numbers and security codes never get stored or shown to the model.
  const message = typeof body.message === 'string' ? redactCardData(body.message).text : body.message

  if (!visitorId || !message) {
    return NextResponse.json(
      { error: 'visitorId and message are required' },
      { status: 400, headers: CORS_HEADERS }
    )
  }

  if (message.length > 2000) {
    return NextResponse.json(
      { error: 'Message is too long' },
      { status: 400, headers: CORS_HEADERS }
    )
  }

  const supabase = createServiceClient()

  const { data: tenant, error: tenantError } = await supabase
    .from('tenants')
    .select('id, ai_persona_prompt, knowledge_base, status, escalation_contacts, booking_config, message_templates, channel_settings')
    .eq('slug', slug)
    .maybeSingle()

  if (tenantError || !tenant) {
    return NextResponse.json({ error: 'Hotel not found' }, { status: 404, headers: CORS_HEADERS })
  }

  // Website chat switched off under Integrations → Guest channels.
  if ((tenant.channel_settings as { widget?: boolean } | null)?.widget === false) {
    return NextResponse.json(
      { conversationId: null, reply: 'Our chat assistant is offline right now. Please write to us by email or WhatsApp and we will get back to you.' },
      { headers: CORS_HEADERS }
    )
  }

  const tenantId = tenant.id
  const syntheticPhone = `web:${visitorId}`

  const { data: existingGuestForLimit } = await supabase
    .from('guests')
    .select('id')
    .eq('tenant_id', tenantId)
    .eq('phone', syntheticPhone)
    .maybeSingle()

  if (existingGuestForLimit) {
    const windowStart = new Date(
      Date.now() - RATE_LIMIT_WINDOW_MINUTES * 60 * 1000
    ).toISOString()

    const { data: recentConversations } = await supabase
      .from('conversations')
      .select('id')
      .eq('tenant_id', tenantId)
      .eq('guest_id', existingGuestForLimit.id)
      .eq('channel', 'widget')

    const conversationIds = (recentConversations ?? []).map((c) => c.id)

    if (conversationIds.length > 0) {
      const { count } = await supabase
        .from('messages')
        .select('id', { count: 'exact', head: true })
        .in('conversation_id', conversationIds)
        .eq('sender_type', 'guest')
        .gte('created_at', windowStart)

      if ((count ?? 0) >= RATE_LIMIT_MAX_MESSAGES) {
        return NextResponse.json(
          { error: "You're sending messages too quickly — please wait a few minutes and try again." },
          { status: 429, headers: CORS_HEADERS }
        )
      }
    }
  }

  const { data: guest, error: guestError } = await supabase
    .from('guests')
    .upsert({ tenant_id: tenantId, phone: syntheticPhone }, { onConflict: 'tenant_id,phone' })
    .select()
    .single()

  if (guestError || !guest) {
    return NextResponse.json(
      { error: `Failed to upsert guest: ${guestError?.message}` },
      { status: 500, headers: CORS_HEADERS }
    )
  }

  // The hotel's PMS (Cloudbeds, …) — null if none is connected.
  const pms = await pmsForTenant(supabase, tenantId)

  const reservationTool = pms
    ? {
        lookupReservation: async (confirmationNumber?: string) => {
          // Website visitors have no phone on file, so a number is required here.
          if (!confirmationNumber) {
            return { found: false, note: 'Ask the guest for their confirmation number.' }
          }
          return pms.lookupReservation(confirmationNumber)
        },
      }
    : undefined

  const arrivalUpdateTool = pms
    ? {
        updateArrivalTime: async (input: { confirmationNumber: string; arrivalTime: string }) =>
          pms.updateArrivalTime(input.confirmationNumber, input.arrivalTime),
      }
    : undefined

  // A widget guest has no WhatsApp of their own — staff escalation and
  // waitlist notifications still need to reach staff over WhatsApp, so the
  // tenant's own connection is fetched here purely for that purpose.
  const { data: whatsappForEscalation } = await supabase
    .from('tenant_integrations')
    .select('status, credentials, config')
    .eq('tenant_id', tenantId)
    .eq('integration_type', 'whatsapp')
    .maybeSingle()

  const escalationContacts = parseEscalationContacts(tenant.escalation_contacts)
  const escalationTool =
    escalationContacts.length > 0 && whatsappForEscalation?.status === 'connected'
      ? {
          categories: escalationContacts.map((c) => ({ key: c.key, description: c.description })),
          escalateToStaff: async (input: {
            category: string
            roomNumber?: string
            summary: string
            urgency?: string
          }) => {
            const contact = findEscalationContact(escalationContacts, input.category)
            if (!contact) {
              return { success: false, error: `No ${input.category} contact configured` }
            }
            const phoneNumberId = (whatsappForEscalation.config as { phone_number_id?: string })
              ?.phone_number_id
            if (!phoneNumberId) {
              return { success: false, error: 'No phone_number_id configured for WhatsApp' }
            }
            return dispatchEscalation({
              db: supabase,
              tenantId,
              contact,
              phoneNumberId,
              credentials: whatsappForEscalation.credentials,
              guestIdentifier: 'website chat',
              input,
              messageTemplates: tenant.message_templates,
              conversationId: conversationId as string,
              guestId: guest.id as string,
            })
          },
        }
      : undefined

  const waitlistTool = {
    joinWaitlist: async (input: {
      fullName: string
      email: string
      phone: string
      dateRequested: string
      checkIn?: string
      checkOut?: string
      notes?: string
    }) => {
      const { error: insertError } = await supabase.from('waitlist_entries').insert({
        tenant_id: tenantId,
        guest_id: guest.id,
        full_name: input.fullName,
        email: input.email,
        phone: input.phone,
        date_requested: input.dateRequested,
        check_in: /^\d{4}-\d{2}-\d{2}$/.test(input.checkIn ?? '') ? input.checkIn : null,
        check_out: /^\d{4}-\d{2}-\d{2}$/.test(input.checkOut ?? '') ? input.checkOut : null,
        notes: input.notes ?? null,
      })

      if (insertError) {
        return { success: false, error: insertError.message }
      }

      // Notification is best-effort — the entry above is saved regardless.
      const reservationsContact = findEscalationContact(escalationContacts, 'reservations')?.phone
      if (reservationsContact && whatsappForEscalation?.status === 'connected') {
        const phoneNumberId = (whatsappForEscalation.config as { phone_number_id?: string })
          ?.phone_number_id
        if (phoneNumberId) {
          await notifyStaff(
            phoneNumberId,
            whatsappForEscalation.credentials,
            reservationsContact,
            input.phone,
            {
              category: 'reservations',
              summary: `Waitlist request (website chat): ${input.fullName}, wants ${input.dateRequested}. Contact: ${input.email} / ${input.phone}${input.notes ? `. Notes: ${input.notes}` : ''}`,
            },
            tenant.message_templates,
            input.fullName
          )
        }
      }

      return { success: true }
    },
  }

  const registerReservationTool = {
    registerReservation: async (confirmationNumber: string) => {
      const { error: upsertError } = await supabase
        .from('guest_reservations')
        .upsert(
          { tenant_id: tenantId, guest_id: guest.id, confirmation_number: confirmationNumber },
          { onConflict: 'tenant_id,guest_id' }
        )
      if (upsertError) {
        return { success: false, error: upsertError.message }
      }
      return { success: true }
    },
  }

  let knownGuestContext = ''
  if (pms) {
    const { data: savedReservation } = await supabase
      .from('guest_reservations')
      .select('confirmation_number')
      .eq('tenant_id', tenantId)
      .eq('guest_id', guest.id)
      .maybeSingle()

    if (savedReservation) {
      try {
        {
          const liveLookup = (await pms.lookupReservation(
            savedReservation.confirmation_number
          )) as { found?: boolean; [key: string]: unknown }
          if (liveLookup?.found && isLiveReservation(liveLookup)) {
            knownGuestContext = `KNOWN GUEST CONTEXT\n\nThis guest's identity and active reservation have already been confirmed. Their reservation details:\n${JSON.stringify(liveLookup)}\n\nDo not ask them for their name or confirmation number again unless they explicitly want to look up or update a different reservation. Use these details directly.\n\n`
          }
        }
      } catch {
        // Best-effort only — treat as unidentified if the live check fails.
      }
    }
  }

  const { data: existingConversation } = await supabase
    .from('conversations')
    .select('id, status')
    .eq('tenant_id', tenantId)
    .eq('guest_id', guest.id)
    .eq('channel', 'widget')
    .neq('status', 'closed')
    .maybeSingle()

  let conversationId = existingConversation?.id
  let conversationStatus = existingConversation?.status

  if (!conversationId) {
    const { data: newConversation, error: conversationError } = await supabase
      .from('conversations')
      .insert({
        tenant_id: tenantId,
        guest_id: guest.id,
        channel: 'widget',
        status: 'active',
        last_message_at: new Date().toISOString(),
      })
      .select()
      .single()

    if (conversationError || !newConversation) {
      return NextResponse.json(
        { error: `Failed to create conversation: ${conversationError?.message}` },
        { status: 500, headers: CORS_HEADERS }
      )
    }
    conversationId = newConversation.id
    conversationStatus = newConversation.status
  } else {
    await supabase
      .from('conversations')
      .update({ last_message_at: new Date().toISOString() })
      .eq('id', conversationId)
  }

  const { data: guestMessage, error: messageError } = await supabase
    .from('messages')
    .insert({
      tenant_id: tenantId,
      conversation_id: conversationId,
      sender_type: 'guest',
      content: message,
    })
    .select()
    .single()

  if (messageError || !guestMessage) {
    return NextResponse.json(
      { error: `Failed to log message: ${messageError?.message}` },
      { status: 500, headers: CORS_HEADERS }
    )
  }

  if (conversationStatus === 'human_takeover') {
    return NextResponse.json(
      {
        conversationId,
        reply: "A member of our team is handling your conversation directly and will reply shortly.",
        humanTakeover: true,
      },
      { headers: CORS_HEADERS }
    )
  }

  const { data: history } = await supabase
    .from('messages')
    .select('sender_type, content')
    .eq('conversation_id', conversationId)
    .in('sender_type', ['guest', 'lana'])
    .order('created_at', { ascending: true })

  const claudeMessages = (history ?? []).map((m) => ({
    role: m.sender_type === 'guest' ? ('user' as const) : ('assistant' as const),
    content: m.content,
  }))

  const systemPrompt =
    knownGuestContext +
    (tenant.ai_persona_prompt ??
      'You are a helpful, warm hotel concierge assistant. Answer guest questions clearly and concisely.') +
    buildKnowledgeBaseSection(tenant.knowledge_base as string | null) +
    buildBookingLinkInstruction(tenant.booking_config as Record<string, unknown>) +
    (pms?.checkAvailability ? AVAILABILITY_INSTRUCTION : '') +
    FUTURE_GUEST_ONLY_KB +
    RESERVATION_CHANGES

  const roomPhotosTool = pms ? buildRoomPhotosTool(pms) : undefined

  // Payment links: Cloudbeds Pay-by-Link or Lodgify (direct bookings only — the server decides who qualifies).
  const paymentTool = pms?.cloudbeds || pms?.lodgify
    ? makePaymentTool({
        tenantId,
        conversationId: conversationId as string,
        guestId: guest.id as string,
        channel: 'widget',
        senderPhone: null,
        escalate: async (summary: string) => escalationTool?.escalateToStaff({ category: 'billing', summary, urgency: 'normal' }),
      })
    : undefined

  let replyText: string
  try {
    const result = await generateReply(
      systemPrompt,
      claudeMessages,
      reservationTool,
      escalationTool,
      arrivalUpdateTool,
      waitlistTool,
      registerReservationTool,
      undefined,
      roomPhotosTool,
      makeReviewTool({ tenantId, conversationId: conversationId as string, guestName: null, source: 'widget' }),
      paymentTool,
      pms ? buildAvailabilityTool(pms) : undefined
    )
    // The widget shows plain text, so room photos go out as links.
    const photoLinks = (result.photoUrls ?? []).join('\n')
    replyText = [result.text || (photoLinks || result.paymentUrl ? '' : '😊'), photoLinks, result.paymentUrl && !result.text.includes(result.paymentUrl) ? result.paymentUrl : ''].filter(Boolean).join('\n\n')
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'AI generation failed' },
      { status: 500, headers: CORS_HEADERS }
    )
  }

  await supabase.from('messages').insert({
    tenant_id: tenantId,
    conversation_id: conversationId,
    sender_type: 'lana',
    content: replyText,
  })

  return NextResponse.json({ conversationId, reply: replyText }, { headers: CORS_HEADERS })
}
