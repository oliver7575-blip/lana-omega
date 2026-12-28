'use client'

import { useEffect } from 'react'

/**
 * Escalón's assistant is called Leo, not Lana. On Escalón's pages this swaps the name everywhere it is shown
 * (labels, buttons, help texts, notes, the tab title), also in text that arrives later from the server.
 * What people type in fields (the AI persona, the knowledge base) is never touched.
 */
const SKIP = new Set(['TEXTAREA', 'INPUT', 'SCRIPT', 'STYLE', 'CODE', 'PRE'])

function swap(t: string): string {
  return t
    .replace(/\bLana\b/g, 'Leo').replace(/\bLANA\b/g, 'LEO')
    .replace(/\bon her own\b/g, 'on his own').replace(/\bShe\b/g, 'He').replace(/\bshe\b/g, 'he')
}
const HAS = /\bLana\b|\bLANA\b/

function fixText(n: Node) {
  const p = n.parentElement
  if (!p || SKIP.has(p.tagName) || p.isContentEditable) return
  const v = n.nodeValue ?? ''
  if (HAS.test(v)) n.nodeValue = swap(v)
}

function fixAttrs(el: Element) {
  for (const a of ['title', 'placeholder', 'aria-label']) {
    const v = el.getAttribute(a)
    if (v && HAS.test(v)) el.setAttribute(a, swap(v))
  }
}

function fixNode(n: Node) {
  if (n.nodeType === Node.TEXT_NODE) return fixText(n)
  if (n.nodeType !== Node.ELEMENT_NODE) return
  fixAttrs(n as Element)
  const w = document.createTreeWalker(n, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  let c: Node | null = w.nextNode()
  while (c) {
    if (c.nodeType === Node.TEXT_NODE) fixText(c)
    else fixAttrs(c as Element)
    c = w.nextNode()
  }
}

export default function AssistantNameSwap() {
  useEffect(() => {
    const isEscalon = () => document.documentElement.dataset.brand === 'escalon' || location.hostname.includes('escalon')
    if (!isEscalon()) {
      // The hotel's look may arrive a moment later (from the panel's shell); check once more then.
      const t = setTimeout(() => { if (isEscalon()) start() }, 1500)
      return () => clearTimeout(t)
    }
    return start()
    function start() {
      fixNode(document.documentElement)
      if (/\bLana\b/.test(document.title)) document.title = swap(document.title)
      const mo = new MutationObserver((list) => {
        for (const m of list) {
          if (m.type === 'characterData') fixNode(m.target)
          else if (m.type === 'attributes') fixNode(m.target)
          else m.addedNodes.forEach(fixNode)
        }
      })
      mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['title', 'placeholder', 'aria-label'] })
      return () => mo.disconnect()
    }
  }, [])
  return null
}
