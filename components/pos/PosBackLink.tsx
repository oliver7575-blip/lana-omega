'use client'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

/** "← Admin" above the POS sub-pages; on the main bar screen it sits right above the map instead. */
export default function PosBackLink() {
  if (usePathname() === '/pos') return null
  return (
    <div className="mb-4 flex items-center justify-between text-xs">
      <Link href="/" className="text-[color:var(--pos-mute)] no-underline hover:text-[color:var(--pos-text)]">← Admin</Link>
    </div>
  )
}
