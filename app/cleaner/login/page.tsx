'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { cleanerEmail } from '@/lib/cleaner-login'

/** Login for cleaning staff (username + password created by the hotel in the Cleaning panel). Spanish, phone-first. */
export default function CleanerLoginPage() {
  const router = useRouter()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    if (!username.trim() || !password) {
      setError('Escribe tu usuario y tu contraseña.')
      return
    }
    setBusy(true)
    const { error } = await createClient().auth.signInWithPassword({ email: cleanerEmail(username), password })
    setBusy(false)
    if (error) {
      setError('Usuario o contraseña incorrectos.')
      return
    }
    router.push('/cleaner')
    router.refresh()
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-[#0b1633] px-5 text-[#eaf0fb]">
      <form onSubmit={submit} className="w-full max-w-sm">
        <p className="text-center text-[13px] uppercase tracking-[.18em] text-[#9fb3dc]">Limpieza</p>
        <h1 className="mb-8 mt-1 text-center text-[28px] font-bold text-white">Iniciar sesión</h1>
        <label className="mb-1 block text-[14px] text-[#cfdcff]">Usuario o correo</label>
        <input
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="username"
          className="mb-4 w-full rounded-xl border border-[#8fb4ff]/30 bg-[#16285c] px-4 py-3.5 text-[18px] text-white outline-none focus:border-[#8fb4ff]"
        />
        <label className="mb-1 block text-[14px] text-[#cfdcff]">Contraseña</label>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          autoComplete="current-password"
          className="mb-4 w-full rounded-xl border border-[#8fb4ff]/30 bg-[#16285c] px-4 py-3.5 text-[18px] text-white outline-none focus:border-[#8fb4ff]"
        />
        {error && <p className="mb-4 rounded-xl bg-red-500/15 px-4 py-2 text-[14px] text-red-200">{error}</p>}
        <button disabled={busy} className="w-full rounded-xl bg-emerald-500 py-4 text-[18px] font-bold text-white disabled:opacity-60">
          {busy ? 'Entrando…' : 'Entrar'}
        </button>
        <p className="mt-6 text-center text-[13px] text-[#9fb3dc]">¿Olvidaste tu contraseña? Pide a la oficina una nueva.</p>
      </form>
    </main>
  )
}
