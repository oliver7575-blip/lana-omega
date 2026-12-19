import type { Metadata } from 'next'
import { createServiceClient } from '@/lib/supabase/service'

// Guests see the hotel's name in the browser tab, not "Lana Admin".
export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params
  const { data } = await createServiceClient().from('tenants').select('name').eq('slug', slug).maybeSingle()
  const name = (data?.name as string | undefined) ?? 'Book your stay'
  return { title: `${name} · Book your stay`, description: `Book your stay at ${name}.`, robots: { index: true, follow: true } }
}

export default function BookLayout({ children }: { children: React.ReactNode }) {
  return children
}
