'use client'

import { useEffect, useRef, useState } from 'react'
import { api } from './shared'

export interface PdfTable { title: string; head: string[]; rows: (string | number)[][]; rightFrom?: number }
export interface PdfReport {
  title: string; period: string; notes?: string; file: string
  kpis?: [string, string][]
  tables: PdfTable[]
}
interface Brand { logo: string | null; name: string; address: string }

/** Build the PDF in the browser (jsPDF) and download it. */
async function makePdf(r: PdfReport, brand: Brand) {
  const { jsPDF } = await import('jspdf')
  const autoTable = (await import('jspdf-autotable')).default
  const doc = new jsPDF({ unit: 'mm', format: 'a4' })
  const W = doc.internal.pageSize.getWidth()
  const M = 14
  let y = M
  if (brand.logo) {
    const img = new Image()
    img.src = brand.logo
    await img.decode().catch(() => {})
    const h = 18, w = img.width && img.height ? Math.min(60, (img.width / img.height) * h) : h
    doc.addImage(brand.logo, brand.logo.startsWith('data:image/png') ? 'PNG' : 'JPEG', M, y, w, h)
  }
  doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(40)
  doc.text(brand.name, W - M, y + 5, { align: 'right' })
  doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(110)
  if (brand.address) doc.text(doc.splitTextToSize(brand.address, 80), W - M, y + 10, { align: 'right' })
  y += 26
  doc.setDrawColor(94, 61, 143); doc.setLineWidth(0.6); doc.line(M, y, W - M, y)
  y += 8
  doc.setFont('helvetica', 'bold'); doc.setFontSize(16); doc.setTextColor(30)
  doc.text(r.title, M, y)
  y += 6
  doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); doc.setTextColor(90)
  doc.text(r.period, M, y)
  if (r.notes) { y += 4.5; doc.setFontSize(8); doc.text(doc.splitTextToSize(r.notes, W - 2 * M), M, y) }
  y += 7
  if (r.kpis?.length) {
    const per = 4, gap = 3, bw = (W - 2 * M - gap * (per - 1)) / per, bh = 14
    r.kpis.forEach(([l, v], i) => {
      const x = M + (i % per) * (bw + gap), yy = y + Math.floor(i / per) * (bh + gap)
      doc.setFillColor(241, 236, 248); doc.roundedRect(x, yy, bw, bh, 2, 2, 'F')
      doc.setFontSize(7); doc.setTextColor(110); doc.text(l.toUpperCase(), x + 3, yy + 5)
      doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(30); doc.text(v, x + 3, yy + 11)
      doc.setFont('helvetica', 'normal')
    })
    y += Math.ceil(r.kpis.length / per) * (bh + gap) + 4
  }
  for (const t of r.tables) {
    if (y > 260) { doc.addPage(); y = M }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.setTextColor(30)
    doc.text(t.title, M, y)
    const right = t.rightFrom ?? 1
    autoTable(doc, {
      startY: y + 2, head: [t.head], body: t.rows.length ? t.rows : [[ 'Nothing in this period', ...t.head.slice(1).map(() => '') ]],
      margin: { left: M, right: M }, theme: 'striped',
      styles: { fontSize: 7.5, cellPadding: 1.4, textColor: 40 },
      headStyles: { fillColor: [94, 61, 143], textColor: 255, fontStyle: 'bold' },
      alternateRowStyles: { fillColor: [247, 245, 251] },
      columnStyles: Object.fromEntries(t.head.map((_, i) => [i, { halign: i >= right ? 'right' : 'left' }])),
      didParseCell: (d) => { if (d.section === 'head') d.cell.styles.halign = d.column.index >= right ? 'right' : 'left' },
    })
    y = ((doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY) + 9
  }
  const pages = doc.getNumberOfPages()
  const stamp = new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p); doc.setFontSize(7.5); doc.setTextColor(140)
    doc.text(`${brand.name} · ${r.title} · created ${stamp}`, M, 290)
    doc.text(`Page ${p} of ${pages}`, W - M, 290, { align: 'right' })
  }
  doc.save(r.file)
}

/** Shrink an uploaded image to max 600px wide (keeps the PDF and the saved setting small). */
function shrink(file: File): Promise<string> {
  return new Promise((ok, bad) => {
    const img = new Image()
    img.onload = () => {
      const s = Math.min(1, 600 / img.width, 300 / img.height)
      const cv = document.createElement('canvas')
      cv.width = Math.round(img.width * s); cv.height = Math.round(img.height * s)
      cv.getContext('2d')!.drawImage(img, 0, 0, cv.width, cv.height)
      ok(cv.toDataURL('image/png'))
      URL.revokeObjectURL(img.src)
    }
    img.onerror = () => bad(new Error('Could not read that image'))
    img.src = URL.createObjectURL(file)
  })
}

/** "PDF report" button + the logo used on it (upload / change / remove). */
export default function PdfButton({ build, disabled }: { build: () => PdfReport | null; disabled?: boolean }) {
  const [brand, setBrand] = useState<Brand | null>(null)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  useEffect(() => { api<Brand>('/api/pms/report-logo').then(setBrand).catch(() => setBrand({ logo: null, name: '', address: '' })) }, [])

  async function upload(f: File | undefined) {
    if (!f) return
    setErr(null)
    try {
      const logo = await shrink(f)
      await api('/api/pms/report-logo', { method: 'POST', body: JSON.stringify({ logo }) })
      setBrand((b) => ({ ...(b ?? { name: '', address: '' }), logo }))
    } catch (e) { setErr((e as Error).message) }
    if (fileRef.current) fileRef.current.value = ''
  }
  async function remove() {
    if (!confirm('Remove the logo from PDF reports?')) return
    try { await api('/api/pms/report-logo', { method: 'DELETE' }); setBrand((b) => b && { ...b, logo: null }) } catch (e) { setErr((e as Error).message) }
  }
  async function pdf() {
    const r = build()
    if (!r || !brand) return
    setBusy(true); setErr(null)
    try { await makePdf(r, brand) } catch (e) { setErr((e as Error).message) } finally { setBusy(false) }
  }

  return (
    <span className="flex flex-wrap items-center gap-2 text-[12px]">
      <input ref={fileRef} type="file" accept="image/png,image/jpeg" className="hidden" onChange={(e) => upload(e.target.files?.[0])} />
      {brand?.logo ? (
        <span className="flex items-center gap-1.5 rounded-md border border-line bg-white px-1.5 py-0.5">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={brand.logo} alt="Report logo" className="h-5 max-w-[70px] object-contain" />
          <button className="text-navy/60 hover:underline" onClick={() => fileRef.current?.click()}>Change</button>
          <button className="text-navy/60 hover:underline" onClick={remove}>Remove</button>
        </span>
      ) : (
        <button className="text-navy/60 hover:underline" onClick={() => fileRef.current?.click()} disabled={!brand}>+ Logo for PDF</button>
      )}
      <button className="esc-primary rounded-md bg-clay px-3 py-1 text-[13px] font-medium text-white hover:opacity-90 disabled:opacity-50" disabled={disabled || busy || !brand} onClick={pdf}>
        {busy ? 'Creating…' : '⬇ PDF report'}
      </button>
      {err && <span className="text-red-400">{err}</span>}
    </span>
  )
}
