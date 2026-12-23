'use client'

import EmailList from '@/components/email/EmailList'

/** Automatised Email inquiries: emails Lana answered (or that were marked handled). Mark one un-handled to send it back to Email. */
export default function AutomatisedEmailInquiriesPage() {
  return (
    <div className="w-full">
      <h1 className="text-[20px] font-semibold leading-tight tracking-tight text-white">Automatised Email inquiries</h1>
      <p className="mt-1 mb-2 text-sm text-navy/55">Emails that were answered automatically or handled. &quot;Mark un-handled&quot; sends an email back to the Email inbox.</p>
      <EmailList mode="handled" />
    </div>
  )
}
