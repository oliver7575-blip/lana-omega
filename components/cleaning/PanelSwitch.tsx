'use client'

type View = 'maintenance' | 'cleaning'

const WrenchIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z" />
  </svg>
)

const BroomIcon = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M19 3 12 10" />
    <path d="M9.5 11.5c-2 0-4.5 1.5-5.5 4.5l-1 5h5l1.5-2 1 2h3l.5-3.5c.5-2.5-1.5-6-4.5-6z" />
  </svg>
)

const OPTIONS: { key: View; label: string; Icon: () => React.JSX.Element; on: string }[] = [
  { key: 'maintenance', label: 'Maintenance', Icon: WrenchIcon, on: 'bg-[#4a7fe0] text-white shadow-[0_2px_10px_rgba(74,127,224,.45)]' },
  { key: 'cleaning', label: 'Cleaning', Icon: BroomIcon, on: 'bg-[#1fa874] text-white shadow-[0_2px_10px_rgba(31,168,116,.45)]' },
]

/** Maintenance / Cleaning switch at the top of the Maintenance/Cleaning page — the coloured side is the panel you are in. */
export default function PanelSwitch({ view, onChange }: { view: View; onChange: (v: View) => void }) {
  return (
    <div role="tablist" aria-label="Maintenance or Cleaning" className="inline-flex items-center gap-1 rounded-xl border border-[#8fb4ff]/30 bg-[#0d1938]/70 p-1">
      {OPTIONS.map(({ key, label, Icon, on }) => {
        const active = view === key
        return (
          <button
            key={key}
            role="tab"
            aria-selected={active}
            onClick={() => !active && onChange(key)}
            className={`flex items-center gap-2 rounded-lg px-4 py-1.5 text-[16px] font-semibold leading-tight transition-colors ${
              active ? on : 'text-[#9fb3dc] hover:bg-white/[0.06] hover:text-white'
            }`}
          >
            <Icon />
            {label}
          </button>
        )
      })}
    </div>
  )
}
