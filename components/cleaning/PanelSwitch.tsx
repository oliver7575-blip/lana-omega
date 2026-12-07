'use client'

/** "Maintenance | Cleaning" switch at the top of the Maintenance page. */
export default function PanelSwitch({ view, onChange }: { view: 'maintenance' | 'cleaning'; onChange: (v: 'maintenance' | 'cleaning') => void }) {
  return (
    <div className="flex items-center gap-1">
      {(['maintenance', 'cleaning'] as const).map((v) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          className={`rounded-lg px-2 py-0.5 text-[20px] font-semibold leading-tight tracking-tight transition-colors ${
            view === v ? 'text-white' : 'text-[#9fb3dc]/55 hover:text-[#cfdcff]'
          }`}
        >
          {v === 'maintenance' ? 'Maintenance' : 'Cleaning'}
        </button>
      ))}
    </div>
  )
}
