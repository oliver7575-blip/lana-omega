import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'

// The panel always opens on the Dashboard; the Inbox lives at /inbox.
// Hotels on Omega's own PMS open on their own Dashboard instead of the Cloudbeds one.
export default async function Home() {
  const supabase = await createClient()
  const { data: tenantId } = await supabase.rpc('current_tenant_id')
  const { data } = await supabase
    .from('tenant_integrations')
    .select('id')
    .eq('tenant_id', (tenantId as string | null) ?? '00000000-0000-0000-0000-000000000000')
    .eq('integration_type', 'pms_omega')
    .eq('status', 'connected')
    .limit(1)
  redirect(data && data.length > 0 ? '/pms/dashboard' : '/cloudbeds')
}
