import Link from 'next/link'

/** Full-screen olive shell for the bar panel: sits over the admin sidebar so it feels like its own app on an iPad or phone. */
export default function PosLayout({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="pos-shell fixed inset-0 z-[70] overflow-y-auto text-[color:var(--pos-text)]"
      style={{
        background: 'radial-gradient(1200px 600px at 10% -10%, var(--pos-glow-1) 0%, transparent 60%), radial-gradient(900px 500px at 100% 0%, var(--pos-glow-2) 0%, transparent 55%), var(--pos-bg)',
        paddingTop: 'env(safe-area-inset-top)',
        WebkitTapHighlightColor: 'transparent',
      }}
    >
      <div className="mx-auto max-w-[1400px] px-4 pb-10 pt-4 md:px-6">
        <div className="mb-4 flex items-center justify-between text-xs">
          <Link href="/" className="text-[color:var(--pos-mute)] no-underline hover:text-[color:var(--pos-text)]">← Admin</Link>
        </div>
        {children}
      </div>
    </div>
  )
}
