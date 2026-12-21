export type Lang = 'en' | 'es'

export const T = {
  en: {
    book: 'Book your stay', checkIn: 'Check-in', checkOut: 'Check-out', adults: 'Adults', children: 'Children', search: 'See availability',
    nights: (n: number) => `${n} night${n === 1 ? '' : 's'}`, guests: (n: number) => `up to ${n} guests`,
    select: 'Select', soldOut: 'Sold out', noRooms: 'No rooms available for these dates. Try other dates.',
    taxes: 'Total incl. IVA 16% + ISH 3%', perNight: 'per night',
    nonRefundable: 'Non-refundable · pay in full now', freeCancel: (d: number | null) => d == null ? 'Flexible' : `Free cancellation until ${d} days before arrival`,
    deposit: (n: number) => `Pay ${n} night${n === 1 ? '' : 's'} deposit now, the rest at the hotel`,
    yourDetails: 'Your details', name: 'Full name', firstName: 'First name', lastName: 'Last name', email: 'Email', phone: 'Phone / WhatsApp', country: 'Country', arrival: 'Estimated arrival time', notes: 'Requests (optional)',
    accept: 'I accept the cancellation policy and the booking conditions.', pay: (a: string) => `Pay ${a} and confirm`, back: 'Back',
    payNow: 'Due now', payLater: 'At the hotel', total: 'Total', processing: 'Redirecting to secure payment…',
    cancelled: 'The payment was cancelled. Your rooms are held for a few more minutes — you can try again.',
    doneTitle: 'Booking confirmed', doneWait: 'Confirming your payment…', doneCode: 'Confirmation number', doneFail: 'We could not confirm the payment yet. If you paid, you will receive an email shortly; otherwise please try again or contact us.',
    doneThanks: (n: string) => `Thank you${n ? `, ${n}` : ''}! We look forward to welcoming you.`, newSearch: 'Make another booking',
    notFound: 'This booking page does not exist.',
    needRooms: (g: number, n: number) => `For ${g} guests you need at least ${n} rooms. Add the rooms you want below.`,
    addRoom: 'Add room', yourRooms: 'Your rooms', remove: 'Remove', placed: (a: number, b: number) => `${a} of ${b} guests placed`,
    continue: 'Continue', roomN: (n: number) => `Room ${n}`, oneAdultEach: 'Each room needs at least one adult.',
    left: (n: number) => `${n} left`, groupCodes: 'Rooms',
  },
  es: {
    book: 'Reserva tu estancia', checkIn: 'Llegada', checkOut: 'Salida', adults: 'Adultos', children: 'Niños', search: 'Ver disponibilidad',
    nights: (n: number) => `${n} noche${n === 1 ? '' : 's'}`, guests: (n: number) => `hasta ${n} huéspedes`,
    select: 'Elegir', soldOut: 'Agotado', noRooms: 'No hay habitaciones disponibles para estas fechas. Prueba otras fechas.',
    taxes: 'Total con IVA 16% + ISH 3%', perNight: 'por noche',
    nonRefundable: 'No reembolsable · pago total ahora', freeCancel: (d: number | null) => d == null ? 'Flexible' : `Cancelación gratis hasta ${d} días antes de la llegada`,
    deposit: (n: number) => `Paga ${n} noche${n === 1 ? '' : 's'} de depósito ahora, el resto en el hotel`,
    yourDetails: 'Tus datos', name: 'Nombre completo', firstName: 'Nombre', lastName: 'Apellido', email: 'Correo', phone: 'Teléfono / WhatsApp', country: 'País', arrival: 'Hora estimada de llegada', notes: 'Peticiones (opcional)',
    accept: 'Acepto la política de cancelación y las condiciones de reserva.', pay: (a: string) => `Pagar ${a} y confirmar`, back: 'Atrás',
    payNow: 'A pagar ahora', payLater: 'En el hotel', total: 'Total', processing: 'Redirigiendo al pago seguro…',
    cancelled: 'El pago fue cancelado. Tus habitaciones quedan apartadas unos minutos más — puedes intentarlo de nuevo.',
    doneTitle: 'Reserva confirmada', doneWait: 'Confirmando tu pago…', doneCode: 'Número de confirmación', doneFail: 'Aún no pudimos confirmar el pago. Si pagaste, recibirás un correo en breve; si no, inténtalo de nuevo o contáctanos.',
    doneThanks: (n: string) => `¡Gracias${n ? `, ${n}` : ''}! Te esperamos.`, newSearch: 'Hacer otra reserva',
    notFound: 'Esta página de reservas no existe.',
    needRooms: (g: number, n: number) => `Para ${g} huéspedes necesitas al menos ${n} habitaciones. Agrega abajo las que quieras.`,
    addRoom: 'Agregar habitación', yourRooms: 'Tus habitaciones', remove: 'Quitar', placed: (a: number, b: number) => `${a} de ${b} huéspedes acomodados`,
    continue: 'Continuar', roomN: (n: number) => `Habitación ${n}`, oneAdultEach: 'Cada habitación necesita al menos un adulto.',
    left: (n: number) => `quedan ${n}`, groupCodes: 'Habitaciones',
  },
}

export function pickLang(param: string | null): Lang {
  if (param === 'es' || param === 'en') return param
  if (typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('es')) return 'es'
  return 'en'
}

export const money = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' MXN'
