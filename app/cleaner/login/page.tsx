import { redirect } from 'next/navigation'

/** Everyone signs in on the normal login page; cleaners are sent to their feed from there. */
export default function CleanerLoginRedirect() {
  redirect('/login')
}
