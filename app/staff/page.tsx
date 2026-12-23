'use client'

import { useEffect, useState } from 'react'
import Link from 'next/link'

interface StaffMember {
  id: string
  email: string
  full_name: string | null
  role: string
  phone?: string
  created_at: string
}

const ROLE_LABEL: Record<string, string> = { owner: 'Owner', admin: 'Admin', employee: 'Employee', observer: 'Observer', cleaning: 'Cleaning', maintenance: 'Maintenance', staff: 'Staff' }
const ROLE_HELP: Record<string, string> = {
  owner: 'Full access to the panel, including deleting the hotel.',
  admin: 'Full access to the panel and settings.',
  employee: 'Works in the panel like an Admin (calendar, reservations, messages, bar POS…) but doesn’t see Maintenance, Cleaning, Shifts & payroll or Staff.',
  observer: 'Sees everything an Admin sees (chats, reservations, every side panel) but can’t change anything: no edits to reservations, no messages or emails sent, no settings.',
  cleaning: 'Signs in on the normal login page with their username — sees only their cleaning page (clock in/out, rooms, guest requests). Assign their rooms under Maintenance → Cleaning → Cleaning staff.',
  maintenance: 'Signs in on the normal login page with their username — sees the hotel day, calendar and their own maintenance tasks (can’t pick or assign rooms). Linked to the Maintenance staff member with the same phone number, or added there.',
}

export default function StaffPage() {
  const [staff, setStaff] = useState<StaffMember[]>([])
  const [loading, setLoading] = useState(true)
  const [showForm, setShowForm] = useState(false)
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [fullName, setFullName] = useState('')
  const [role, setRole] = useState('admin')
  const [phone, setPhone] = useState('+52')
  const [username, setUsername] = useState('')
  const [hotels, setHotels] = useState<{ id: string; name: string }[]>([])
  const [pickedHotels, setPickedHotels] = useState<string[]>([])
  const isCleaning = role === 'cleaning' || role === 'maintenance'
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<string | null>(null)

  async function loadStaff() {
    setLoading(true)
    const res = await fetch('/api/staff')
    const json = await res.json()
    setStaff(json.staff ?? [])
    setLoading(false)
  }

  // Owners manage everyone; Admins only Observers.
  const [myRole, setMyRole] = useState<string | null>(null)
  const isOwner = myRole === 'owner'
  useEffect(() => {
    fetch('/api/shell').then((r) => r.json()).then((j: { role?: string }) => {
      setMyRole(j.role ?? null)
      if (j.role !== 'owner') setRole('observer')
    }).catch(() => {})
  }, [])

  useEffect(() => {
    loadStaff()
    fetch('/api/tenants').then((r) => r.json()).then((j: { tenants?: { tenant_id: string; name: string }[] }) => {
      const list = (j.tenants ?? []).map((t) => ({ id: t.tenant_id, name: t.name }))
      setHotels(list)
      setPickedHotels(list.map((h) => h.id))
    }).catch(() => {})
  }, [])

  async function handleInvite() {
    setSaving(true)
    setMessage(null)
    const res = await fetch('/api/staff', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(isCleaning ? { fullName, phone, username: username || fullName.split(' ')[0], password, role } : { email, password, fullName, role, phone, ...(role === 'observer' ? { hotelIds: pickedHotels } : {}) }),
    })
    const json = await res.json()
    setSaving(false)
    if (!res.ok) {
      setMessage(`Error: ${json.error}`)
      return
    }
    setMessage(
      isCleaning
        ? `Added ${fullName}. They sign in at ${window.location.origin}/login with username "${json.staff?.email}" and the password you chose.`
        : `Added ${email}.`
    )
    setShowForm(false)
    setEmail('')
    setPassword('')
    setFullName('')
    setPhone('+52')
    setUsername('')
    setRole('admin')
    loadStaff()
  }

  async function handleRole(staffId: string, who: string, newRole: string) {
    setMessage(null)
    const res = await fetch('/api/staff', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId, role: newRole }),
    })
    const json = await res.json()
    if (!res.ok) {
      setMessage(`Error: ${json.error}`)
      loadStaff()
      return
    }
    setMessage(`${who} is now ${ROLE_LABEL[newRole]}. They may need to sign out and back in.`)
    loadStaff()
  }

  async function handleRemove(staffId: string, staffEmail: string, staffRole: string) {
    if (!confirm(`Remove ${staffEmail}? This deletes their account entirely.`)) return
    setMessage(null)
    const res = await fetch('/api/staff', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ staffId, role: staffRole }),
    })
    const json = await res.json()
    if (!res.ok) {
      setMessage(`Error: ${json.error}`)
      return
    }
    setMessage(`Removed ${staffEmail}.`)
    loadStaff()
  }

  if (loading) {
    return <main style={{ maxWidth: 640, margin: '80px auto' }}>Loading...</main>
  }

  return (
    <main style={{ maxWidth: 640, margin: '80px auto', fontFamily: 'sans-serif' }}>
      <p>
        <Link href="/">← Dashboard</Link>
      </p>
      <h1>Staff</h1>
      <p style={{ fontSize: 13 }}><Link href="/observer-log">Observer activity log →</Link></p>
      <p style={{ fontSize: 13, color: 'rgba(231,233,240,0.6)' }}>
        Panel users only (Owner, Admin, Employee, Observer). Cleaning and maintenance staff — and their logins — are added under{' '}
        <Link href="/maintenance">Maintenance</Link> and <Link href="/cleaning">Cleaning</Link>.
      </p>
      {message && <p>{message}</p>}

      {staff.filter((s) => s.role !== 'cleaning' && s.role !== 'maintenance').map((s) => (
        <div
          key={s.id}
          style={{
            border: '1px solid #34508f',
            borderRadius: 8,
            padding: 12,
            marginBottom: 8,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <div>
            <strong>{s.full_name || s.email}</strong> — {ROLE_LABEL[s.role] ?? s.role}
            <br />
            <span style={{ color: 'rgba(231,233,240,0.55)', fontSize: 13 }}>
              {s.role === 'cleaning' || s.role === 'maintenance' ? `Username: ${s.email}` : s.email}
              {s.phone ? ` · +${s.phone}` : ''}
            </span>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            {isOwner && ['owner', 'admin', 'employee', 'observer'].includes(s.role) && (
              <select aria-label="Change role" value={s.role} onChange={(e) => handleRole(s.id, s.full_name || s.email, e.target.value)}>
                <option value="owner">Owner</option>
                <option value="admin">Admin</option>
                <option value="employee">Employee</option>
                <option value="observer">Observer</option>
              </select>
            )}
          {(isOwner || s.role === 'observer' || s.role === 'employee') && <button onClick={() => handleRemove(s.id, s.full_name || s.email, s.role)}>Remove</button>}
          </div>
        </div>
      ))}

      {!showForm ? (
        <button onClick={() => setShowForm(true)} style={{ marginTop: 16 }}>
          + Invite staff member
        </button>
      ) : (
        <div style={{ marginTop: 16, border: '1px solid #34508f', borderRadius: 8, padding: 16 }}>
          <div style={{ marginBottom: 8 }}>
            <label>Role</label>
            <br />
            <select value={role} onChange={(e) => setRole(e.target.value)} style={{ padding: 6 }}>
              {isOwner && <option value="owner">Owner</option>}
              {isOwner && <option value="admin">Admin</option>}
              <option value="employee">Employee</option>
              <option value="observer">Observer</option>
            </select>
            <p style={{ margin: '4px 0 0', fontSize: 13, color: 'rgba(231,233,240,0.6)' }}>{ROLE_HELP[role]}</p>
            {role === 'observer' && hotels.length > 1 && (
              <div style={{ margin: '8px 0 0', fontSize: 13 }}>
                <div style={{ color: 'rgba(231,233,240,0.6)', marginBottom: 4 }}>Hotels this Observer can see:</div>
                {hotels.map((h) => (
                  <label key={h.id} style={{ display: 'block' }}>
                    <input type="checkbox" checked={pickedHotels.includes(h.id)} onChange={(e) => setPickedHotels((p) => (e.target.checked ? [...p, h.id] : p.filter((x) => x !== h.id)))} /> {h.name}
                  </label>
                ))}
              </div>
            )}
          </div>
          <div style={{ marginBottom: 8 }}>
            <label>Full name</label>
            <br />
            <input value={fullName} onChange={(e) => setFullName(e.target.value)} style={{ width: '100%', padding: 6 }} />
          </div>
          <div style={{ marginBottom: 8 }}>
            <label>Phone number (WhatsApp)</label>
            <br />
            <input value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="+52 958 123 4567" style={{ width: '100%', padding: 6 }} />
          </div>
          {isCleaning ? (
            <>
              <div style={{ marginBottom: 8 }}>
                <label>Username or email (what they type to sign in)</label>
                <br />
                <input value={username} autoCapitalize="none" onChange={(e) => setUsername(e.target.value)} placeholder={fullName.split(' ')[0]?.toLowerCase() || 'ana'} style={{ width: '100%', padding: 6 }} />
              </div>
            </>
          ) : (
            <div style={{ marginBottom: 8 }}>
              <label>Email</label>
              <br />
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} style={{ width: '100%', padding: 6 }} />
            </div>
          )}
          <div style={{ marginBottom: 8 }}>
            <label>{isCleaning ? 'Password' : 'Temporary password'}</label>
            <br />
            <input type="text" value={password} onChange={(e) => setPassword(e.target.value)} style={{ width: '100%', padding: 6 }} />
          </div>
          <button disabled={saving} onClick={handleInvite}>
            {saving ? 'Adding...' : 'Add staff member'}
          </button>
          <button onClick={() => setShowForm(false)} style={{ marginLeft: 8 }}>
            Cancel
          </button>
        </div>
      )}
    </main>
  )
}
