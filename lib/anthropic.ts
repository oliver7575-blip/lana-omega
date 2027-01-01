import type { ReviewTool, ReviewToolInput } from './reviews'
import type { PaymentTool, PaymentToolInput } from './payments/lana-tool'
/** The model behind every guest-facing reply. */
export const CONCIERGE_MODEL = 'claude-sonnet-5'

/** Returned by the model when a guest message needs no answer (e.g. "gracias"). */
export const NO_REPLY_TOKEN = '[NO_REPLY]'

interface ClaudeMessage {
  role: 'user' | 'assistant'
  content: unknown
}

interface ReservationTool {
  /** No confirmation number = find the guest's reservation from their phone (WhatsApp only). */
  lookupReservation: (confirmationNumber?: string, lastName?: string, guestName?: string) => Promise<unknown>
}

interface EscalationToolInput {
  category: string
  roomNumber?: string
  commonArea?: boolean
  /** Cleaning only: a heads-up that needs no action from the team (e.g. the guest is leaving the key in the door). */
  infoOnly?: boolean
  summary: string
  urgency?: 'low' | 'normal' | 'urgent'
}

interface EscalationTool {
  /** Which staff categories exist for this hotel and when to use each. */
  categories: { key: string; description?: string }[]
  escalateToStaff: (input: EscalationToolInput) => Promise<unknown>
  /** The room of the guest's current stay, when the system already knows it (so the guest is never asked for it). */
  knownRoom?: () => string | undefined
}

export interface RoomPhotosResult {
  found: boolean
  roomTypeName?: string
  photoCount?: number
  availableRoomTypes?: string[]
  error?: string
  /** Photo URLs — handed back to the caller to send, never shown to the model. */
  photoUrls?: string[]
  focus?: string
  /** A specific angle was asked for but none of the room's photos shows it. */
  noPhotoOfThat?: boolean
  /** Every photo of this room (or of that part) has already been sent in this chat. */
  allAlreadySent?: boolean
  moreAvailable?: boolean
  photosShow?: string[]
}

interface AvailabilityToolInput {
  checkIn: string
  checkOut: string
  adults?: number
  children?: number
}

interface AvailabilityTool {
  checkAvailability: (input: AvailabilityToolInput) => Promise<unknown>
}

interface RoomPhotosTool {
  getRoomPhotos: (roomType: string, focus?: string) => Promise<RoomPhotosResult>
}

interface ArrivalUpdateToolInput {
  confirmationNumber: string
  arrivalTime: string
}

interface ArrivalUpdateTool {
  updateArrivalTime: (input: ArrivalUpdateToolInput) => Promise<unknown>
}

interface WaitlistToolInput {
  fullName: string
  email: string
  phone: string
  dateRequested: string
  notes?: string
}

interface WaitlistTool {
  joinWaitlist: (input: WaitlistToolInput) => Promise<unknown>
}

interface RegisterReservationTool {
  registerReservation: (confirmationNumber: string) => Promise<unknown>
}

interface ContactButtonToolInput {
  contactName: string
  contactPhone: string
  contactUrl: string
  buttonText: string
}

interface ContactButtonTool {
  // Present only so callers can opt this capability in/out the same way as
  // the other tools. It performs no side effect itself — sending the real
  // WhatsApp interactive button requires the channel credentials, which
  // only the calling route has, so generateReply just captures Claude's
  // intent and hands it back to the caller to actually send.
  enabled: true
}

export interface GenerateReplyResult {
  text: string
  /** True when the model decided the guest's message needs no answer. */
  noReply?: boolean
  /** Room photos the caller should send after the text. */
  photoUrls?: string[]
  contactButton?: {
    contactName: string
    contactPhone: string
    contactUrl: string
    buttonText: string
  } | null
  /** A secure payment link the caller must deliver (a button on WhatsApp, a plain link elsewhere). */
  paymentUrl?: string
  paymentButtonText?: string
}

export async function generateReply(
  systemPrompt: string,
  conversationHistory: ClaudeMessage[],
  reservationTool?: ReservationTool,
  escalationTool?: EscalationTool,
  arrivalUpdateTool?: ArrivalUpdateTool,
  waitlistTool?: WaitlistTool,
  registerReservationTool?: RegisterReservationTool,
  contactButtonTool?: ContactButtonTool,
  roomPhotosTool?: RoomPhotosTool,
  reviewTool?: ReviewTool,
  paymentTool?: PaymentTool,
  availabilityTool?: AvailabilityTool
): Promise<GenerateReplyResult> {
  const tools: Record<string, unknown>[] = []

  if (paymentTool) {
    const who = {
      confirmationNumber: { type: 'string', description: "The reservation's confirmation number if the guest gave one (Cloudbeds number or the booking platform's number). Omit it to use the guest's own WhatsApp number." },
      lastName: { type: 'string', description: 'The last name on the reservation, if the guest told you. Needed when the guest gave a confirmation number.' },
    }
    tools.push(
      {
        name: 'get_payment_options',
        description:
          "Use when a guest wants to PAY, asks how to pay, or asks to pay a deposit or their balance. Looks up what can be paid on their reservation — the server decides who qualifies and the exact amounts, and tells you what to say in 'instruction' (follow it exactly). Do NOT escalate a payment request to staff yourself and do NOT say you will 'connect them with the team': the tool notifies staff automatically when a person is needed. Never ask for card details.",
        input_schema: { type: 'object', properties: who },
      },
      {
        name: 'request_payment_link',
        description:
          "Creates the guest's secure payment link for a deposit or the full balance and sends it with your message. Call it after the guest chose an option from get_payment_options. You can NEVER choose or change an amount. Never write the URL yourself — it is attached automatically. The guest enters card details only on the secure payment page.",
        input_schema: {
          type: 'object',
          properties: {
            ...who,
            option: { type: 'string', enum: ['deposit', 'balance'], description: 'deposit = the deposit amount; balance = everything still owed' },
            language: { type: 'string', description: "The language the guest is writing in: 'es' or 'en'" },
          },
          required: ['option'],
        },
      },
      {
        name: 'check_payment_status',
        description:
          "Use when a guest says they paid, asks whether their payment went through, or asks about a payment link. Returns the VERIFIED status. You may say a payment is received/confirmed ONLY when this returns status 'paid'. Otherwise never claim it is paid.",
        input_schema: { type: 'object', properties: who },
      }
    )
  }

  if (reviewTool) {
    tools.push({
      name: 'record_review',
      description:
        "Save a guest's feedback about their stay to the hotel's Reviews list. Call it when the guest gives real feedback or a rating about Soirée — praise, a complaint about the room or service, suggestions, or how they rated their stay (e.g. 'loved the pool, staff were great', 'the AC was noisy all night', '10/10'). Do NOT call it for questions, small talk, plain thanks ('gracias'), or problems that need fixing right now (escalate those). Call it once per piece of feedback, in addition to replying normally. Never mention to the guest that you saved it.",
      input_schema: {
        type: 'object',
        properties: {
          reviewText: { type: 'string', description: "The guest's feedback in their own words (quote it)" },
          sentiment: { type: 'string', enum: ['positive', 'neutral', 'negative'] },
          rating: { type: 'number', description: 'Only if the guest gave a number rating' },
          ratingScale: { type: 'number', description: 'The maximum of that rating, e.g. 5 or 10' },
          summary: { type: 'string', description: 'One short sentence in English summarising the feedback' },
        },
        required: ['reviewText', 'sentiment'],
      },
    })
  }

  if (reservationTool) {
    tools.push({
      name: 'lookup_reservation',
      description:
        "Look up a guest's reservation in the property management system: dates, room, balance, payment status. Pass the confirmation number if the guest gave one (exactly as given — never question its format). If the guest asks about \"my reservation\" without a number, call this WITHOUT confirmationNumber: on WhatsApp the system finds their reservation from their phone number. Only ask for the confirmation number if that returns found: false.\n\nA single confirmation number can legitimately cover MORE THAN ONE ROOM (common for group/family bookings made through Booking.com, Airbnb, etc.). Always check the `rooms` array in the result, not just `roomName` — if it has more than one entry, list every room to the guest. If a guest insists one confirmation number covers multiple rooms, trust the `rooms` array over any assumption that one number = one room; never tell them it must be a separate confirmation number without checking `rooms` first.",
      input_schema: {
        type: 'object',
        properties: {
          confirmationNumber: {
            type: 'string',
            description: "The guest's reservation confirmation number",
          },
          guestName: {
            type: 'string',
            description: "The guest's full name (first + surname) as they wrote it, when they say they have a booking but gave no confirmation number. Used only when the phone number isn't recognised: the system looks for current guests and upcoming stays with that name. If they only gave first names (for example Elisabeth y Régis, or just the name on their WhatsApp profile), pass those: the system then looks only among arrivals today and tomorrow and current guests, and matches only when exactly one booking fits. Pass it right away — do not ask for the confirmation number first.",
          },
          lastName: {
            type: 'string',
            description: "The surname the guest says is on the booking, if they told you. Only ask for it when a result says linkedToGuest:false (never on WhatsApp, where the reservation is saved to the guest's number automatically).",
          },
        },
        required: [],
      },
    })
  }

  if (escalationTool && escalationTool.categories.length > 0) {
    const categoryGuide = escalationTool.categories
      .map((c) => `- ${c.key}${c.description ? `: ${c.description}` : ''}`)
      .join('\n')
    tools.push({
      name: 'escalate_to_staff',
      description:
        'Send a real, immediate notification directly to hotel staff about something that needs a person. This actually sends a message, so only call it once you have a clear picture of the issue — ask for the room number first if the problem is room-specific and you do not already have it. Call it once per issue, then tell the guest the team has been notified. NEVER tell a guest that staff, Oliver, Lucia or anyone else has been notified or will contact them unless you called this tool in your current reply and it returned success: true. If the guest repeats a request that was escalated earlier in the conversation, call it again. If it returns an error, apologise and tell the guest to write to the hotel instead. If it returns held: true, follow its note exactly (the team starts in the morning) instead of saying they were notified.\n\nRouting: extra drinking water goes to maintenance; towels, sheets, room supplies and anything about cleaning go to the cleaning contact. If the guest has not told you which room they are in and you do not already know it, ask them for their room number (or the name on the booking) before you escalate.\n\nCategories:\n' +
        categoryGuide,
      input_schema: {
        type: 'object',
        properties: {
          category: {
            type: 'string',
            enum: escalationTool.categories.map((c) => c.key),
            description: 'Which staff contact this should go to (see the category list)',
          },
          urgency: {
            type: 'string',
            enum: ['low', 'normal', 'urgent'],
            description: 'How urgent this is. Use urgent only for safety issues, flooding, no power in the room, lockouts and similar.',
          },
          roomNumber: {
            type: 'string',
            description: "The guest's room number. REQUIRED for maintenance and cleaning issues: always establish which room the problem is in before escalating (ask the guest if you don't know it).",
          },
          commonArea: {
            type: 'boolean',
            description: 'true only when the problem is in a shared area (pool, reception, rooftop, corridor) and not in a guest room, so no room number applies.',
          },
          infoOnly: {
            type: 'boolean',
            description: 'cleaning category only: true when the message is just a heads-up that needs NO action from the team (for example the guest is checking out and leaves the key in the door, or says they have left). The cleaner just taps OK. Never true when the guest asks for something to be done.',
          },
          summary: {
            type: 'string',
            description: 'A short, clear summary of the issue for staff to act on. Always write it in Spanish, whatever language the guest uses.',
          },
        },
        required: ['category', 'summary'],
      },
    })
  }

  if (arrivalUpdateTool) {
    tools.push({
      name: 'update_arrival_time',
      description:
        "Update a guest's estimated arrival time on their EXISTING reservation via the property management system. Use this when a guest with a confirmation number tells you what time they expect to arrive. This is a real write to their reservation, not just a note — only call it once you have both a confirmation number and a specific time. If the tool result's error mentions the reservation system itself (unreachable, an API problem, etc.), that is NOT the guest's fault — apologize and say the system is temporarily unavailable, do not ask them to double-check their confirmation number. Only ask the guest to double-check the number if the error says no matching reservation was found.",
      input_schema: {
        type: 'object',
        properties: {
          confirmationNumber: {
            type: 'string',
            description: "The guest's reservation confirmation number",
          },
          arrivalTime: {
            type: 'string',
            description: 'The estimated arrival time in 24-hour HH:MM format, e.g. 15:30',
          },
        },
        required: ['confirmationNumber', 'arrivalTime'],
      },
    })
  }

  if (waitlistTool) {
    tools.push({
      name: 'join_waitlist',
      description:
        "Add a guest to the waitlist — for dates that are fully booked, or any case where the guest wants to be contacted if something opens up. This is a real, permanent record staff will follow up on, so do NOT call it until you have collected ALL of: the guest's full name, their email, AND their phone number, in addition to the dates they want. If any of those three are still missing, ask for them first — do not guess or leave them blank.",
      input_schema: {
        type: 'object',
        properties: {
          fullName: { type: 'string', description: "The guest's full name" },
          email: { type: 'string', description: "The guest's email address" },
          phone: { type: 'string', description: "The guest's phone number" },
          dateRequested: {
            type: 'string',
            description: 'The dates or date range the guest wants, as they described it',
          },
          notes: {
            type: 'string',
            description: 'Any other relevant detail the guest mentioned, optional',
          },
        },
        required: ['fullName', 'email', 'phone', 'dateRequested'],
      },
    })
  }

  if (registerReservationTool) {
    tools.push({
      name: 'register_reservation',
      description:
        "Save a reservation to this guest's profile so they're automatically recognized next time they message, without needing to give their confirmation number again. On WhatsApp, lookup_reservation and update_arrival_time already do this for any reservation number the guest gives (linkedToGuest:true) — only call this for a reservation number the guest gave that was not saved that way.",
      input_schema: {
        type: 'object',
        properties: {
          confirmationNumber: {
            type: 'string',
            description: 'The confirmation number of the reservation the guest just confirmed is theirs',
          },
        },
        required: ['confirmationNumber'],
      },
    })
  }

  if (contactButtonTool) {
    tools.push({
      name: 'send_contact_button',
      description:
        "Signal that the guest should be shown a native WhatsApp button linking directly to a specific contact's WhatsApp chat, instead of writing out a raw link. Use this when recommending or sharing contact details for a tour guide, taxi driver, or delivery service that has a real WhatsApp contact available. After calling this, still write a short, warm conversational reply mentioning who the contact is and their phone number — the button itself is added separately by the system, so do not include the raw WhatsApp URL in your reply text.",
      input_schema: {
        type: 'object',
        properties: {
          contactName: { type: 'string', description: "The contact's name" },
          contactPhone: {
            type: 'string',
            description: "The contact's phone number in display format, e.g. +52 958 128 5454",
          },
          contactUrl: {
            type: 'string',
            description: "The contact's wa.me WhatsApp link",
          },
          buttonText: {
            type: 'string',
            description: 'Short button label, e.g. "WhatsApp Kevin"',
          },
        },
        required: ['contactName', 'contactPhone', 'contactUrl', 'buttonText'],
      },
    })
  }

  if (availabilityTool) {
    tools.push({
      name: 'check_availability',
      description:
        "Check which rooms are free for a stay. Use it whenever a guest asks whether rooms or a specific room are available, or what is open for given dates. Pass check-in and check-out as YYYY-MM-DD (check-out is the departure day, e.g. 'tonight for 2 nights' = today and today+2). Returns the room types that are free with price per night / total when known, or anyAvailable: false. Answer the guest yes/no from the result.",
      input_schema: {
        type: 'object',
        properties: {
          checkIn: { type: 'string', description: 'Arrival date, YYYY-MM-DD' },
          checkOut: { type: 'string', description: 'Departure date, YYYY-MM-DD (the day after the last night)' },
          adults: { type: 'number', description: 'Number of adults (default 2 if the guest did not say)' },
          children: { type: 'number', description: 'Number of children (default 0)' },
        },
        required: ['checkIn', 'checkOut'],
      },
    })
  }

  if (roomPhotosTool) {
    tools.push({
      name: 'send_room_photos',
      description:
        "Send the guest real photos of one room type. Use this when a guest asks to see photos or pictures of a room or unit. The photos are sent automatically after your reply — just write a short, warm line introducing them and do not paste any image links. If the result says the room type wasn't found, tell the guest which room types exist (from availableRoomTypes) and ask which one they'd like to see. Each call sends photos the guest hasn't received yet in this chat, so when a guest asks for more photos, call this again for the same room: they get new ones. If the result has allAlreadySent, tell the guest that is every photo available of that room (or that part). If moreAvailable is true you may offer to send more. If the result has noPhotoOfThat, tell the guest honestly that there is no photo of that part of the room (you may mention what the photos do show, from photosShow) and that the team can help.",
      input_schema: {
        type: 'object',
        properties: {
          roomType: {
            type: 'string',
            description: 'The room type the guest wants to see, as they described it (e.g. "rooftop", "king bedroom")',
          },
          focus: {
            type: 'string',
            enum: ['bed', 'bathroom', 'balcony_terrace', 'pool', 'view', 'kitchen', 'living_area', 'entrance_exterior'],
            description: 'Set this when the guest asks for a specific part of the room (the bathroom, the balcony, the pool, the view, the kitchen…). Only photos showing that part are sent. Leave it out for a general set of photos.',
          },
        },
        required: ['roomType'],
      },
    })
  }

  // Anthropic-hosted web search, for genuinely current info (weather, closures).
  // Turned off automatically for the rest of this reply if the API rejects it.
  let useWebSearch = process.env.DISABLE_WEB_SEARCH !== 'true'

  const messages: ClaudeMessage[] = [...conversationHistory]
  let contactButtonResult: GenerateReplyResult['contactButton'] = null
  let photoUrls: string[] = []
  let paymentUrlResult: string | undefined
  let paymentButtonText: string | undefined

  let retriedCutOff = false
  for (let i = 0; i < 6; i++) {
    const response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY!,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: CONCIERGE_MODEL,
        max_tokens: 1500,
        system: systemPrompt,
        messages,
        ...(tools.length > 0 || useWebSearch
          ? {
              tools: [
                ...tools,
                ...(useWebSearch ? [{ type: 'web_search_20250305', name: 'web_search', max_uses: 2 }] : []),
              ],
            }
          : {}),
      }),
    })

    if (!response.ok) {
      const errText = await response.text()
      if (useWebSearch && response.status === 400 && /web_search/i.test(errText)) {
        console.error('[concierge] web search unavailable, continuing without it', errText.slice(0, 200))
        useWebSearch = false
        i--
        continue
      }
      throw new Error(`Anthropic API error: ${response.status} ${errText}`)
    }

    const data = await response.json()

    // A long server-side web search can pause the turn; hand it back to continue.
    if (data.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: data.content })
      continue
    }

    if (data.stop_reason === 'tool_use') {
      const toolUseBlocks = (data.content as { type: string }[]).filter(
        (b) => b.type === 'tool_use'
      ) as { type: string; id: string; name: string; input: Record<string, unknown> }[]

      messages.push({ role: 'assistant', content: data.content })

      // Sonnet may call several tools in one turn — every call needs a result.
      const results: { type: 'tool_result'; tool_use_id: string; content: string }[] = []
      for (const block of toolUseBlocks) {
        let result: unknown = { success: false, error: `Tool ${block.name} is not available` }

        if (block.name === 'lookup_reservation' && reservationTool) {
          const num = String(block.input.confirmationNumber ?? '').trim()
          result = await reservationTool.lookupReservation(num || undefined, String(block.input.lastName ?? '').trim() || undefined, String(block.input.guestName ?? '').trim() || undefined)
        } else if (block.name === 'escalate_to_staff' && escalationTool) {
          const esc = block.input as unknown as EscalationToolInput
          if (!String(esc.roomNumber ?? '').trim() && !esc.commonArea) {
            const known = escalationTool.knownRoom?.()
            if (known) esc.roomNumber = known
          }
          if ((esc.category === 'maintenance' || esc.category === 'cleaning') && !String(esc.roomNumber ?? '').trim() && !esc.commonArea) {
            // Staff can't act on a room problem without knowing the room: never send it without one.
            result = { success: false, error: "NOT SENT. The room number is missing. Ask the guest which room they are in (or the name on the booking) and wait for the answer before calling this again. Do not tell the guest anyone was notified. If this is genuinely about a shared area (pool, reception, rooftop, corridor) and not a guest room, call again with commonArea: true." }
          } else {
            result = await escalationTool.escalateToStaff(esc)
          }
        } else if (block.name === 'update_arrival_time' && arrivalUpdateTool) {
          result = await arrivalUpdateTool.updateArrivalTime(
            block.input as unknown as ArrivalUpdateToolInput
          )
        } else if (block.name === 'join_waitlist' && waitlistTool) {
          result = await waitlistTool.joinWaitlist(block.input as unknown as WaitlistToolInput)
        } else if (block.name === 'register_reservation' && registerReservationTool) {
          result = await registerReservationTool.registerReservation(
            block.input.confirmationNumber as string
          )
        } else if (block.name === 'send_room_photos' && roomPhotosTool) {
          const photos = await roomPhotosTool.getRoomPhotos(block.input.roomType as string, block.input.focus as string | undefined)
          if (photos.found && photos.photoUrls?.length) photoUrls = photos.photoUrls
          // The model only needs to know how many photos go out, not the URLs.
          const { photoUrls: _omit, ...forModel } = photos
          void _omit
          result = forModel
        } else if (block.name === 'check_availability' && availabilityTool) {
          result = await availabilityTool.checkAvailability(block.input as unknown as AvailabilityToolInput)
        } else if (block.name === 'record_review' && reviewTool) {
          result = await reviewTool.recordReview(block.input as unknown as ReviewToolInput)
        } else if (block.name === 'send_contact_button' && contactButtonTool) {
          contactButtonResult = block.input as unknown as ContactButtonToolInput
          result = { success: true }
        } else if (block.name === 'get_payment_options' && paymentTool) {
          result = await paymentTool.paymentOptions(block.input as unknown as PaymentToolInput)
        } else if (block.name === 'request_payment_link' && paymentTool) {
          const r = await paymentTool.requestPaymentLink(block.input as unknown as PaymentToolInput)
          result = r.result
          if (r.paymentUrl) {
            paymentUrlResult = r.paymentUrl
            paymentButtonText = r.buttonText
          }
        } else if (block.name === 'check_payment_status' && paymentTool) {
          result = await paymentTool.paymentStatus(block.input as unknown as PaymentToolInput)
        }

        const ok = (result as { success?: boolean; found?: boolean } | null) ?? {}
        console.log(
          `[concierge-tool] ${block.name} ${JSON.stringify(block.input).slice(0, 300)} → ${
            ok.success === false || ok.found === false ? 'FAILED ' : 'ok '
          }${JSON.stringify(result).slice(0, 300)}`
        )
        results.push({ type: 'tool_result', tool_use_id: block.id, content: JSON.stringify(result) })
      }

      messages.push({ role: 'user', content: results })
      continue
    }

    const text = ((data.content ?? []) as { type: string; text?: string }[])
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('')
      .trim()
    // A reply that stopped for any reason other than finishing (token limit, refusal…) or that ends mid-sentence
    // must never go to a guest: ask again once.
    const cutOff = text && !text.includes(NO_REPLY_TOKEN) && (data.stop_reason !== 'end_turn' || !/[.!?¡¿)\]*\p{Extended_Pictographic}\u{FE0F}"”']\s*$/u.test(text))
    if (cutOff) {
      console.error('[concierge] reply looked cut off', JSON.stringify({ stop_reason: data.stop_reason, blocks: (data.content ?? []).map((b: { type: string }) => b.type), tail: text.slice(-60) }))
      if (!retriedCutOff) {
        retriedCutOff = true
        i--
        continue
      }
    }
    if ((!text || text.includes(NO_REPLY_TOKEN)) && !paymentUrlResult) {
      // Nothing to say (e.g. the guest just wrote "gracias"). Photos still go out.
      return { text: '', noReply: true, contactButton: null, photoUrls }
    }
    // A payment link must never go out without a message around it.
    const body = text && !text.includes(NO_REPLY_TOKEN) ? text : paymentButtonText === 'Pagar ahora' ? 'Aquí está tu enlace de pago seguro 👇' : 'Here is your secure payment link 👇'
    return { text: body, contactButton: contactButtonResult, photoUrls, paymentUrl: paymentUrlResult, paymentButtonText }
  }

  return {
    text: "I'm having trouble handling that right now — a staff member will follow up shortly.",
    contactButton: contactButtonResult,
    photoUrls,
  }
}
