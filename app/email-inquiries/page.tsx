import { redirect } from 'next/navigation'

/** Handled emails now stay in the Email inbox (marked ✓ Handled). Old links land there. */
export default function EmailInquiriesPage() {
  redirect('/email')
}
