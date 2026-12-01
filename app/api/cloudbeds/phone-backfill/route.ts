import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { createClient } from '@/lib/supabase/server'
import { createServiceClient } from '@/lib/supabase/service'
import { backfillPhonesCloudbeds } from '@/lib/phone-backfill'
import { localDate } from '@/lib/tz'

export const maxDuration = 60

/** Staff-only. Default is a dry run (nothing written, numbers never shown); add ?apply=1 to file the numbers. */
export async function GET(request: Request) {
  const c = await cloudbedsForCaller()
  if ('error' in c) return c.error
  const supabase = await createClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  const { data: staff } = user ? await supabase.from('staff_users').select('tenant_id').eq('auth_uid', user.id).single() : { data: null }
  if (!staff) return NextResponse.json({ error: 'Not signed in' }, { status: 401 })
  const apply = new URL(request.url).searchParams.get('apply') === '1'
  try {
    const r = await backfillPhonesCloudbeds(createServiceClient(), staff.tenant_id as string, c.cb, localDate(new Date(), 'America/Mexico_City'), apply)
    return NextResponse.json({ mode: apply ? 'applied' : 'dry-run', ...r })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Cloudbeds error' }, { status: 502 })
  }
}
