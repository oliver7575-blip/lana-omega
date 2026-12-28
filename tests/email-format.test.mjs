import test from 'node:test'
import assert from 'node:assert/strict'
import { htmlToText, emailBodyForRecipients, isBookingGuestRelay } from '../lib/email-format.ts'

const body = '<p>Hola <strong>Stephen</strong>,</p>\n<p>Gracias por elegir hospedarte en Soirée. Tu reserva del 10 de febrero de 2027 al 14 de febrero de 2027 ha sido confirmada con el número 123456789. Estamos muy contentos de recibirte.</p>\n<p><a href="https://example.com/checkin?a=1&amp;b=2"><strong>Hacer check-in en línea</strong></a></p>'

test('keeps long paragraphs intact, accents and the full link', () => {
  const text = htmlToText(body)
  assert.equal(text, 'Hola Stephen,\n\nGracias por elegir hospedarte en Soirée. Tu reserva del 10 de febrero de 2027 al 14 de febrero de 2027 ha sido confirmada con el número 123456789. Estamos muy contentos de recibirte.\n\nHacer check-in en línea: https://example.com/checkin?a=1&b=2')
})
test('old templates with unclosed paragraphs and extra breaks', () => {
  assert.equal(htmlToText('<p>Hola Ana,<p><strong>Confirma tus datos.<p><br><a href=\'https://example.com/checkin\'>Check-in</a><br><br><p>Gracias.</p>'), 'Hola Ana,\n\nConfirma tus datos.\n\nCheck-in: https://example.com/checkin\n\nGracias.')
})
test('booking guest relay uses text only, direct email keeps HTML and text', () => {
  assert.deepEqual(emailBodyForRecipients('abc@guest.booking.com', body), { text: htmlToText(body) })
  assert.deepEqual(emailBodyForRecipients('guest@example.com', body), { html: body, text: htmlToText(body) })
  assert.deepEqual(emailBodyForRecipients('guest@example.com, abc@guest.booking.com', body), { html: body, text: htmlToText(body) })
  assert.deepEqual(emailBodyForRecipients('ABC@GUEST.BOOKING.COM', body, 'custom message'), { text: 'custom message' })
  assert.equal(isBookingGuestRelay('guest@guest.booking.com.example.net'), false)
})
test('does not duplicate a URL or include unsafe link schemes', () => {
  assert.equal(htmlToText('<p><a href="https://example.com">https://example.com</a></p><p><a href="javascript:alert(1)">No</a></p>'), 'https://example.com\n\nNo')
})
test('ignores HTML comments, scripts and style, decodes entities once', () => {
  assert.equal(htmlToText('<!-- comment --><style>body{color:red}</style><p>Jos&#233; &amp; Lucía &amp;lt;</p>'), 'José & Lucía &lt;')
})

test('keeps paragraph-based list bullets attached to their first text', () => {
  const html = '<p>Esto es lo que debes tener en cuenta para tu llegada:</p><ul><li><p><strong>Check-in: 3:00 p.m. – 9:00 p.m.</strong></p><p>Una vez en Zipolite, busca Mezcalería Gota Gorda.</p><p>Si llegas antes, puedes dejar tu equipaje ahí.</p></li><li>\n<p><strong>Para llegadas después de las 9:00 p.m.</strong> avísanos con anticipación.</p></li></ul><p>Gracias.</p>'
  assert.equal(htmlToText(html), 'Esto es lo que debes tener en cuenta para tu llegada:\n\n• Check-in: 3:00 p.m. – 9:00 p.m.\n\nUna vez en Zipolite, busca Mezcalería Gota Gorda.\n\nSi llegas antes, puedes dejar tu equipaje ahí.\n\n• Para llegadas después de las 9:00 p.m. avísanos con anticipación.\n\nGracias.')
})
test('keeps ordinary lists compact and fixes leading line breaks', () => {
  assert.equal(htmlToText('<ul><li>First</li><li>Second</li><li><br><div>Third</div></li></ul>'), '• First\n\n• Second\n\n• Third')
})
test('removes empty bullet markers', () => {
  assert.equal(htmlToText('<ul><li><p></p></li><li><p>Real item</p></li></ul>'), '• Real item')
})
