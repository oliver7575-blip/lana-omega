import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { unreadConversationIds } from '@/lib/inbox'
import { unreadCounts } from '@/lib/item-reads'

/** Sidebar data: who is signed in, hotel name and the unread badges. */
export async function GET() {
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const { data: staff } = await supabase
    .from('staff_users')
    .select('id, tenant_id, role')
    .eq('auth_uid', user.id)
    .single()
  if (!staff) return NextResponse.json({ error: 'No tenant' }, { status: 404 })

  const [{ data: pmsRows }, { data: tenant }, { count: newEscalations }, unreadReservations, unread, { count: paymentsAttention }, { data: tenants }] = await Promise.all([
    supabase.from('tenant_integrations').select('integration_type').in('integration_type', ['pms_cloudbeds', 'pms_lodgify']).eq('status', 'connected'),
    supabase.from('tenants').select('name, slug').eq('id', staff.tenant_id).single(),
    // Escalations that came from an email are already in the Email badge (and handled with the email), so they aren't counted twice.
    supabase.from('escalations').select('id', { count: 'exact', head: true }).eq('status', 'new').is('email_reply', null),
    unreadConversationIds(supabase, staff.id as string, { reservationsOnly: true }).then((ids) => ids.length),
    unreadCounts(supabase, staff.id as string),
    supabase.from('payment_requests').select('id', { count: 'exact', head: true }).in('status', ['needs_review', 'paid_unverified']),
    // Every hotel this login belongs to (for the hotel switcher).
    supabase.rpc('my_tenants'),
  ])

  return NextResponse.json({
    email: user.email ?? '',
    readOnly: staff.role === 'observer',
    role: staff.role,
    tenantName: tenant?.name ?? '',
    brand: tenant?.slug === 'lalo' ? 'lalo' : '',
    pms: (pmsRows ?? []).some((r) => r.integration_type === 'pms_cloudbeds') ? 'cloudbeds' : (pmsRows ?? []).some((r) => r.integration_type === 'pms_lodgify') ? 'lodgify' : null,
    tenantId: staff.tenant_id,
    tenants: ((tenants ?? []) as { tenant_id: string; name: string }[]).map((t) => ({ id: t.tenant_id, name: t.name })),
    unreadReservations,
    unreadEmails: unread.emails,
    unreadReviews: unread.reviews,
    paymentsAttention: paymentsAttention ?? 0,
    newEscalations: newEscalations ?? 0,
  })
}
