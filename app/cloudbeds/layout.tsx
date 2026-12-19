import { redirect } from 'next/navigation'
import { createClient } from '@/lib/supabase/server'

// Hotels on Omega's own PMS have no Cloudbeds pages: send them to the PMS.
export default async function CloudbedsLayout({ children }: { children: React.ReactNode }) {
  const supabase = await createClient()
  const { data: tenantId } = await supabase.rpc('current_tenant_id')
  if (tenantId) {
    const { data } = await supabase
      .from('tenant_integrations')
      .select('id')
      .eq('tenant_id', tenantId as string)
      .eq('integration_type', 'pms_omega')
      .eq('status', 'connected')
      .limit(1)
    if (data?.length) redirect('/pms')
  }
  return <>{children}</>
}
