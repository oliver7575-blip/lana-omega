import { redirect } from 'next/navigation'

/** Email inquiries now live in Email (Inbox, Outbox, Spam, Trash). Old links land there. */
export default function EmailInquiriesPage() {
  redirect('/email')
}
