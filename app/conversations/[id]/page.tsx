import ConversationPanel from '@/components/ConversationPanel'

export const dynamic = 'force-dynamic'

export default async function ConversationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  return (
    <main>
      <ConversationPanel id={id} />
    </main>
  )
}
