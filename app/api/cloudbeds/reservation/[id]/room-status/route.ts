import { NextResponse } from 'next/server'
import { cloudbedsForCaller } from '@/lib/cloudbeds-caller'
import { roomStatusDiagnostic } from '@/lib/cloudbeds-ops'

/** Staff-only: what Cloudbeds reports per room of a reservation (status and check-in/out fields). */
export async function GET(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  const c = await cloudbedsForCaller()
  if ('error' in c) return c.error
  try {
    return NextResponse.json(await roomStatusDiagnostic(c.cb, id))
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Cloudbeds error' }, { status: 502 })
  }
}
