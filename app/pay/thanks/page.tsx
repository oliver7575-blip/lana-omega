/** Public page guests see after paying on Stripe Checkout. */
export default function PayThanks() {
  return (
    <main className="flex min-h-screen items-center justify-center bg-black p-6 text-center">
      <div className="max-w-sm">
        <p className="text-[40px]">✅</p>
        <h1 className="mt-2 text-[20px] font-semibold text-white">Payment received · Pago recibido</h1>
        <p className="mt-2 text-[14px] text-white/70">Thank you! Your payment is being confirmed and you will get a message shortly.</p>
        <p className="mt-1 text-[14px] text-white/70">¡Gracias! Estamos confirmando tu pago y recibirás un mensaje en breve.</p>
      </div>
    </main>
  )
}
