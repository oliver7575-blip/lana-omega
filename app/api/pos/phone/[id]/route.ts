import { NextResponse } from 'next/server'
import { posCaller } from '@/lib/pos-auth'
import { cancelPhonePayment, checkPhonePayment } from '@/lib/pos-phone-pay'

/** Status of a "Pay by phone" payment (the POS polls this while the QR code is shown). */
export async function GET(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const { id } = await params
  try {
    return NextResponse.json({ status: await checkPhonePayment(c.db, c.tenantId, id) })
  } catch (e) {
    return NextResponse.json({ status: 'waiting', error: (e as Error).message })
  }
}

/** Cancel an unpaid QR payment: the items go back on the table. */
export async function DELETE(_r: Request, { params }: { params: Promise<{ id: string }> }) {
  const c = await posCaller()
  if ('error' in c) return c.error
  const { id } = await params
  return NextResponse.json({ status: await cancelPhonePayment(c.db, c.tenantId, id) })
}
