import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { sendWhatsAppMessage } from '@/lib/whatsapp-send'
import { instagramConnection, sendInstagramText } from '@/lib/instagram'
import { createServiceClient } from '@/lib/supabase/service'
import { sendTenantEmail } from '@/lib/email'

const escapeHtml = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const supabase = await createClient()

  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const body = (await request.json()) as { content?: string; via?: 'whatsapp' | 'last' }
  const { content } = body
  const via = body.via === 'last' ? 'last' : 'whatsapp'

  if (!content || !content.trim()) {
    return NextResponse.json({ error: 'content is required' }, { status: 400 })
  }

  const { data: conversation, error: conversationError } = await supabase
    .from('conversations')
    .select('id, tenant_id, channel, guest_id')
    .eq('id', id)
    .single()

  if (conversationError || !conversation) {
    return NextResponse.json({ error: 'Conversation not found' }, { status: 404 })
  }

  // Which conversation (channel) this reply goes out on.
  //  via 'whatsapp': WhatsApp, to the guest's own number.
  //  via 'last': the same way the guest's latest message came in (WhatsApp → WhatsApp, relayed/email → email, …).
  let target = { id: id as string, channel: conversation.channel as string }
  let emailTo: { address: string; subject: string } | null = null
  if (conversation.guest_id) {
    const { data: all } = await supabase.from('conversations').select('id, channel').eq('guest_id', conversation.guest_id)
    const chan = new Map((all ?? []).map((c) => [c.id as string, c.channel as string]))
    if (via === 'last') {
      const { data: lastGuest } = await supabase
        .from('messages')
        .select('conversation_id, content')
        .in('conversation_id', [...chan.keys()])
        .eq('sender_type', 'guest')
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (lastGuest) {
        target = { id: lastGuest.conversation_id as string, channel: chan.get(lastGuest.conversation_id as string) ?? 'whatsapp' }
        if (target.channel === 'email') {
          const head = String(lastGuest.content ?? '').match(/^\[Email from (\S+?)(?: via [^:\]]+)?(?::\s*([^\]]*))?\]/)
          if (head?.[1]) emailTo = { address: head[1], subject: (head[2] ?? '').trim() }
        }
      } else if (conversation.channel === 'email') {
        // They haven't written yet (we only emailed them): write to the address on their booking.
        const { data: g } = await supabase.from('guests').select('email').eq('id', conversation.guest_id).maybeSingle()
        if (g?.email) emailTo = { address: g.email as string, subject: '' }
      }
    } else if (conversation.channel === 'email') {
      // WhatsApp wanted from an email thread: use the guest's WhatsApp conversation.
      const wa = (all ?? []).find((c) => c.channel === 'whatsapp')
      if (wa) target = { id: wa.id as string, channel: 'whatsapp' }
      else return NextResponse.json({ error: "This guest has no WhatsApp number yet — use \"Reply to last message\" to answer by email." }, { status: 400 })
    }
  }
  if (target.channel === 'email' && !emailTo) {
    return NextResponse.json({ error: "Couldn't tell which email address to reply to." }, { status: 400 })
  }
  if (emailTo && /^(express|automated|no-?reply)@airbnb\.com$/i.test(emailTo.address)) {
    return NextResponse.json({ error: "This older Airbnb message was saved without its reply address — please answer it in the Airbnb app." }, { status: 400 })
  }
  const logged = target.channel === 'email' && emailTo ? `[Email sent to ${emailTo.address}${emailTo.subject ? `: Re: ${emailTo.subject.replace(/^re:\s*/i, '')}` : ''}]\n\n${content.trim()}` : content.trim()

  const { data: message, error: messageError } = await supabase
    .from('messages')
    .insert({
      tenant_id: conversation.tenant_id,
      conversation_id: target.id,
      sender_type: 'staff',
      content: logged,
    })
    .select()
    .single()

  if (messageError || !message) {
    return NextResponse.json(
      { error: `Failed to send message: ${messageError?.message}` },
      { status: 500 }
    )
  }

  await supabase
    .from('conversations')
    .update({ last_message_at: new Date().toISOString() })
    .in('id', [...new Set([id, target.id])])

  // A manual reply from the panel takes the conversation over: Lana stays silent until it is handed back.
  await supabase
    .from('conversations')
    .update({ status: 'human_takeover' })
    .in('id', [...new Set([id, target.id])])
    .eq('status', 'active')
  await supabase
    .from('escalations')
    .update({ handled_at: new Date().toISOString(), handled_by: 'auto: team replied in the panel', status: 'read' })
    .in('conversation_id', [...new Set([id, target.id])])
    .is('handled_at', null)
    .like('summary', 'Huésped esperando%')

  // Actually deliver the reply for channels that need an explicit outbound
  // send. WhatsApp requires this; widget conversations are read by the
  // guest on their next poll of the same page, so no outbound push is
  // needed there (a real-time push is a reasonable future improvement,
  // out of scope for this first version).
  let deliveryResult: { success: boolean; error?: string } | null = null

  if (target.channel === 'whatsapp') {
    const { data: guest } = await supabase
      .from('guests')
      .select('phone')
      .eq('id', conversation.guest_id)
      .single()

    const { data: integration } = await supabase
      .from('tenant_integrations')
      .select('credentials, config')
      .eq('tenant_id', conversation.tenant_id)
      .eq('integration_type', 'whatsapp')
      .eq('status', 'connected')
      .maybeSingle()

    const phoneNumberId = (integration?.config as { phone_number_id?: string })?.phone_number_id

    if (guest?.phone && integration?.credentials && phoneNumberId) {
      deliveryResult = await sendWhatsAppMessage(
        phoneNumberId,
        integration.credentials,
        guest.phone,
        content.trim()
      )
    } else {
      deliveryResult = { success: false, error: 'WhatsApp integration not fully configured' }
    }
  }

  if (target.channel === 'email' && emailTo) {
    const svc = createServiceClient()
    const { data: tenant } = await svc.from('tenants').select('name, channel_settings').eq('id', conversation.tenant_id).single()
    const signature = String((tenant?.channel_settings as Record<string, unknown> | null)?.email_signature ?? '').trim()
    const text = content.trim() + (signature ? `\n\n${signature}` : '')
    const relay = /@guest\.booking\.com$/i.test(emailTo.address)
    const { data: orig } = await svc.from('inbound_emails').select('message_id').eq('tenant_id', conversation.tenant_id).eq('from_email', emailTo.address).order('received_at', { ascending: false }).limit(1).maybeSingle()
    const subject = emailTo.subject.replace(/^re:\s*/i, '')
    const html = text.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`).join('')
    deliveryResult = await sendTenantEmail(conversation.tenant_id as string, emailTo.address, relay ? '' : subject ? `Re: ${subject}` : orig ? 'Re: your message' : `${tenant?.name ?? 'Your reservation'}`, html, {
      text: relay ? `${text}\n\n##- Please type your reply above this line -##` : text,
      inReplyTo: (orig?.message_id as string | undefined) ?? undefined,
      references: (orig?.message_id as string | undefined) ?? undefined,
    })
  }

  if (target.channel === 'instagram') {
    const { data: guest } = await supabase.from('guests').select('phone').eq('id', conversation.guest_id).single()
    const { data: integration } = await supabase
      .from('tenant_integrations')
      .select('credentials, config')
      .eq('tenant_id', conversation.tenant_id)
      .eq('integration_type', 'instagram')
      .eq('status', 'connected')
      .maybeSingle()
    const igsid = (guest?.phone as string | undefined)?.replace(/^ig:/, '')
    deliveryResult =
      igsid && integration?.credentials
        ? await sendInstagramText(instagramConnection(integration.credentials, integration.config), igsid, content.trim())
        : { success: false, error: 'Instagram integration not fully configured' }
  }

  return NextResponse.json({ message, deliveryResult })
}
