import InboxSplit from '@/components/InboxSplit'

export const dynamic = 'force-dynamic'

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ q?: string; c?: string }> }) {
  const { q, c } = await searchParams
  return <InboxSplit q={q} c={c} />
}
