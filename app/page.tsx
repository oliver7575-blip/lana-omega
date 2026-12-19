import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'

// The panel always opens on the Dashboard; the Inbox lives at /inbox.
// Hotels on Omega's own PMS open on its calendar instead of the Cloudbeds dashboard.
export default async function Home() {
  const supabase = await createClient()
  const { data } = await supabase
    .from('tenant_integrations')
    .select('id')
    .eq('integration_type', 'pms_omega')
    .eq('status', 'connected')
    .limit(1)
  redirect(data && data.length > 0 ? '/pms' : '/cloudbeds')
}
